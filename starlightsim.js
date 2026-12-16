/**
 * Hercules DJControl Starlight simulator (development without the USB console).
 *
 * - `backend` mimics the parts of easymidi that controller.js uses
 *   (getInputs/getOutputs, Input with on("message"), Output with send(), close()).
 * - `start()` serves a small web UI: buttons, knobs, faders and jog wheels send the
 *   same MIDI messages as the real console; LED messages from Hercules are shown live.
 *
 * Activation: automatic — controller.js falls back to this backend while no real Starlight
 * is in the MIDI list and switches back when one appears. Force it with --sim (npm run sim).
 * UI: the config editor shows a "Simulator" tab (/sim/) while the simulator is active;
 * without the editor (JsonEditor false) start() serves it standalone.
 */
const http = require("http");
const { EventEmitter } = require("events");
const { exec } = require("child_process");
const log = require("./logger.js");

const HOST = "127.0.0.1";
const DEFAULT_PORT = 5556;
const DEVICE_NAME = "DJControl Starlight";

const hub = new EventEmitter();
hub.setMaxListeners(50);

let deviceName = DEVICE_NAME;
let plugged = true;
let active = false;           // true while controller.js drives the simulator backend
let controllerGetter = () => null;
const ledState = {};          // "ch|note" -> velocity sent by Hercules
const potiState = {};         // "ch|cc" -> last value sent by the UI
const trafficLog = [];        // recent MIDI lines for the UI
const MAX_TRAFFIC = 200;

function pushTraffic(dir, msg)
{
    const entry = { t: Date.now(), dir, msg };
    trafficLog.push(entry);
    if(trafficLog.length > MAX_TRAFFIC)
        trafficLog.splice(0, trafficLog.length - MAX_TRAFFIC);
    hub.emit("traffic", entry);
}

// ---- easymidi-compatible backend ---------------------------------------------

class SimInput extends EventEmitter
{
    constructor(name)
    {
        super();
        if(!plugged)
            throw new Error("No MIDI input found with name '" + name + "' (simulator unplugged)");
        deviceName = name || DEVICE_NAME;
        this.closed = false;
        this.forward = (msg) => {
            if(!this.closed)
                this.emit("message", msg);
        };
        hub.on("in", this.forward);
    }

    close()
    {
        this.closed = true;
        hub.off("in", this.forward);
    }
}

class SimOutput
{
    constructor(name)
    {
        if(!plugged)
            throw new Error("No MIDI output found with name '" + name + "' (simulator unplugged)");
        this.closed = false;
    }

    send(type, args)
    {
        if(this.closed || !plugged)
            return;
        const msg = Object.assign({ _type: type }, args);
        if(type === "noteon")
        {
            const id = msg.channel + "|" + msg.note;
            ledState[id] = msg.velocity;
            hub.emit("led", { id, velocity: msg.velocity });
        }
        pushTraffic("out", msg);
    }

    close()
    {
        this.closed = true;
    }
}

const backend = {
    getInputs: () => plugged ? [deviceName] : [],
    getOutputs: () => plugged ? [deviceName] : [],
    Input: SimInput,
    Output: SimOutput
};

// Inject a message as if the console had sent it
function inject(msg)
{
    if(!plugged)
        return false;
    pushTraffic("in", msg);
    hub.emit("in", msg);
    return true;
}

function setPlugged(value)
{
    plugged = !!value;
    if(!plugged)
    {
        Object.keys(ledState).forEach((k) => delete ledState[k]);
        hub.emit("in-close");
    }
    hub.emit("plug", plugged);
    log.info("Simulator: console " + (plugged ? "plugged in" : "unplugged"));
}

// Set by controller.js when it switches to / away from the simulator backend
function setActive(value)
{
    const v = !!value;
    if(v === active)
        return;
    active = v;
    hub.emit("active", active);
}

function isActive()
{
    return active;
}

function onActiveChange(fn)
{
    hub.on("active", fn);
    return () => hub.off("active", fn);
}

function setControllerGetter(fn)
{
    controllerGetter = typeof fn === "function" ? fn : () => null;
}

// ---- web UI -----------------------------------------------------------------

function sendJson(res, code, obj)
{
    res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(obj));
}

function readBody(req)
{
    return new Promise((resolve, reject) => {
        let data = "";
        req.on("data", (c) => {
            data += c;
            if(data.length > 64 * 1024)
            {
                reject(new Error("body too large"));
                req.destroy();
            }
        });
        req.on("end", () => resolve(data));
        req.on("error", reject);
    });
}

function layoutOf(getController)
{
    const c = getController ? getController() : null;
    const layerName = c ? c.CurrentLayerName : "Elements";
    const elements = c && Array.isArray(c[layerName]) ? c[layerName] : [];
    return {
        device: deviceName,
        plugged,
        layer: layerName === "Elements1" ? 1 : 0,
        controllerReady: !!c,
        midiOk: !!(c && c.MidiOk),
        elements: elements.map((e) => ({
            part: e.Part, name: e.Name, type: e.Type, msgType: e.MsgType,
            channel: e.Channel, controller: e.Controller, on: e.OnValue, off: e.OffValue,
            id: e.Id, mappedTo: e.MappedTo || "", btnTyp: e.BtnTyp
        })),
        leds: Object.assign({}, ledState),
        potis: Object.assign({}, potiState)
    };
}

function handleEvents(req, res, getController)
{
    res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        Connection: "keep-alive"
    });
    const send = (ev, data) => {
        try { res.write("event: " + ev + "\ndata: " + JSON.stringify(data) + "\n\n"); } catch(e) {}
    };
    send("layout", layoutOf(getController));
    trafficLog.slice(-50).forEach((t) => send("traffic", t));

    const onLed = (d) => send("led", d);
    const onTraffic = (d) => send("traffic", d);
    const onPlug = () => send("layout", layoutOf(getController));
    hub.on("led", onLed);
    hub.on("traffic", onTraffic);
    hub.on("plug", onPlug);

    // Layer / controller changes are not evented: poll cheaply
    let lastKey = "";
    const poll = setInterval(() => {
        const l = layoutOf(getController);
        const key = l.layer + "|" + l.elements.length + "|" + l.midiOk + "|" + l.controllerReady;
        if(key !== lastKey)
        {
            lastKey = key;
            send("layout", l);
        }
    }, 1000);
    const heartbeat = setInterval(() => {
        try { res.write(": ping\n\n"); } catch(e) {}
    }, 15000);

    const cleanup = () => {
        clearInterval(poll);
        clearInterval(heartbeat);
        hub.off("led", onLed);
        hub.off("traffic", onTraffic);
        hub.off("plug", onPlug);
    };
    req.on("close", cleanup);
}

function validMidi(m)
{
    if(!m || (m.type !== "noteon" && m.type !== "cc"))
        return null;
    const ch = Number(m.channel);
    const num = Number(m.number);
    const val = Number(m.value);
    if(![ch, num, val].every((n) => Number.isInteger(n)) || ch < 0 || ch > 15 || num < 0 || num > 127 || val < 0 || val > 127)
        return null;
    if(m.type === "noteon")
        return { channel: ch, note: num, velocity: val, _type: "noteon" };
    return { channel: ch, controller: num, value: val, _type: "cc" };
}

/**
 * Serve simulator routes: "/sim", "/sim/" (page) and "/api/sim/*". Returns false when the
 * path is not a simulator route. Used by configeditor.js and by the standalone start().
 */
async function handleRequest(req, res, url, getController)
{
    const getC = typeof getController === "function" ? getController : controllerGetter;
    const p = url.pathname;
    if(p === "/sim" || p === "/sim/")
    {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end(PAGE_HTML);
        return true;
    }
    if(!p.startsWith("/api/sim/"))
        return false;
    try
    {
        if(p === "/api/sim/status" && req.method === "GET")
            sendJson(res, 200, { active, plugged });
        else if(p === "/api/sim/events" && req.method === "GET")
            handleEvents(req, res, getC);
        else if(p === "/api/sim/layout" && req.method === "GET")
            sendJson(res, 200, layoutOf(getC));
        else if(p === "/api/sim/midi" && req.method === "POST")
        {
            let body;
            try { body = JSON.parse(await readBody(req) || "{}"); }
            catch(e) { sendJson(res, 400, { error: "invalid JSON" }); return true; }
            const msg = validMidi(body);
            if(!msg)
            {
                sendJson(res, 400, { error: "expected {type:noteon|cc, channel 0-15, number 0-127, value 0-127}" });
                return true;
            }
            if(msg._type === "cc")
                potiState[msg.channel + "|" + msg.controller] = msg.value;
            const ok = inject(msg);
            sendJson(res, ok ? 200 : 409, ok ? { ok: true } : { error: "console unplugged" });
        }
        else if(p === "/api/sim/plug" && req.method === "POST")
        {
            let body;
            try { body = JSON.parse(await readBody(req) || "{}"); }
            catch(e) { sendJson(res, 400, { error: "invalid JSON" }); return true; }
            setPlugged(body.plugged !== false);
            sendJson(res, 200, { ok: true, plugged });
        }
        else
            sendJson(res, 404, { error: "Not found" });
    }
    catch(err)
    {
        log.warn("Simulator: " + (err && err.message ? err.message : err));
        if(!res.headersSent)
            sendJson(res, 500, { error: String(err && err.message ? err.message : err) });
    }
    return true;
}

/** Standalone simulator server (when the config editor is off, and in tests). "/" = simulator page. */
function start(options)
{
    const opts = options || {};
    const port = (opts.port !== undefined && Number(opts.port) >= 0) ? Number(opts.port) : DEFAULT_PORT;
    const getController = typeof opts.getController === "function" ? opts.getController : undefined;

    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url || "/", "http://" + HOST + ":" + port);
        if(url.pathname === "/" || url.pathname === "/index.html")
            url.pathname = "/sim/";
        if(!(await handleRequest(req, res, url, getController)))
            res.writeHead(404).end("Not found");
    });

    server.on("error", (err) => {
        if(err.code === "EADDRINUSE")
            log.warn("Simulator: port " + port + " already in use");
        else
            log.warn("Simulator: " + (err.message || err));
    });

    server.listen(port, HOST, () => {
        const url = "http://" + HOST + ":" + server.address().port + "/";
        log.info("Starlight simulator on " + url);
        if(opts.openBrowser !== false)
        {
            const cmd = process.platform === "win32" ? ("start \"\" \"" + url + "\"")
                : process.platform === "darwin" ? ("open \"" + url + "\"")
                : ("xdg-open \"" + url + "\"");
            exec(cmd, () => {});
        }
    });
    return server;
}

const PAGE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Starlight simulator — Hercules</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --bg:#15171c; --panel:#20232b; --line:#323743; --fg:#e6e8ee; --dim:#8a90a0; --acc:#4ea1ff; }
  * { box-sizing: border-box; }
  body { margin:0; font:14px/1.35 system-ui, Segoe UI, sans-serif; background:var(--bg); color:var(--fg); }
  header { display:flex; gap:16px; align-items:center; padding:10px 16px; border-bottom:1px solid var(--line); flex-wrap:wrap; }
  header h1 { font-size:16px; margin:0; font-weight:600; }
  .pill { padding:2px 10px; border-radius:999px; background:var(--panel); border:1px solid var(--line); color:var(--dim); }
  .pill.ok { color:#7ee2a8; border-color:#2f6b4b; } .pill.bad { color:#ff8a8a; border-color:#7a3333; }
  header button { margin-left:auto; }
  main { display:grid; grid-template-columns: 1fr minmax(260px, 0.8fr) 1fr; gap:14px; padding:14px; }
  section.deck, section.center { background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:12px; }
  h2 { font-size:13px; text-transform:uppercase; letter-spacing:.08em; color:var(--dim); margin:0 0 10px; }
  .row { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:12px; }
  button { font:inherit; color:var(--fg); background:#2b303b; border:1px solid #3c4352; border-radius:8px; padding:8px 10px; cursor:pointer; user-select:none; min-width:64px; }
  button:hover { border-color:#56607a; }
  button.lit { background:#c9302c; border-color:#ff6b66; color:#fff; box-shadow:0 0 10px #ff4a4a88; }
  button.pressed { transform:translateY(1px); }
  button .fn { display:block; font-size:11px; color:var(--dim); }
  button.lit .fn { color:#ffe0e0; }
  button.unmapped { opacity:.5; }
  .pads { display:grid; grid-template-columns: repeat(4, 1fr); gap:6px; margin-bottom:12px; }
  .pads button { min-width:0; padding:10px 4px; }
  .ctl { display:flex; align-items:center; gap:8px; margin-bottom:8px; }
  .ctl label { width:120px; color:var(--dim); font-size:12px; }
  .ctl label b { color:var(--fg); font-weight:500; }
  .ctl input[type=range] { flex:1; accent-color: var(--acc); }
  .ctl output { width:34px; text-align:right; font-variant-numeric: tabular-nums; }
  .jogwrap { display:flex; align-items:center; gap:12px; margin-bottom:12px; }
  .jog { width:150px; height:150px; border-radius:50%; background: radial-gradient(circle at 50% 50%, #2e3340 0 38%, #1b1e25 39% 62%, #2a2f3a 63%); border:2px solid #3c4352; position:relative; cursor:grab; touch-action:none; }
  .jog .mark { position:absolute; left:50%; top:6px; width:4px; height:22px; margin-left:-2px; background:var(--acc); border-radius:2px; transform-origin: 2px 69px; }
  .jog .hub { position:absolute; inset:52px; border-radius:50%; background:#323846; display:flex; align-items:center; justify-content:center; font-size:11px; color:var(--dim); cursor:pointer; text-align:center; }
  .jog .hub.lit { background:#c9302c; color:#fff; }
  .jogbtns { display:flex; flex-direction:column; gap:6px; }
  .led { display:inline-flex; align-items:center; gap:6px; margin-right:12px; color:var(--dim); font-size:12px; }
  .led i { width:16px; height:16px; border-radius:50%; background:#333; border:1px solid #555; display:inline-block; }
  #traffic { grid-column: 1 / -1; background:#0f1115; border:1px solid var(--line); border-radius:12px; padding:8px 12px; height:180px; overflow:auto; font:12px/1.4 ui-monospace, Consolas, monospace; color:#b9c0cf; }
  #traffic .in { color:#8fd3ff; } #traffic .out { color:#ffd38f; }
  .hint { color:var(--dim); font-size:12px; }
</style>
</head>
<body>
<header>
  <h1>DJControl Starlight — simulator</h1>
  <span class="pill" id="stPlug">…</span>
  <span class="pill" id="stMidi">…</span>
  <span class="pill" id="stLayer">…</span>
  <span class="hint">Jog: mouse wheel, drag or the ◀ ▶ buttons. Keys: A/D = deck A jog, J/L = deck B jog.</span>
  <button id="plugBtn" type="button">Unplug console</button>
</header>
<main>
  <section class="deck" id="deckA"><h2>Deck A</h2></section>
  <section class="center" id="center"><h2>Center</h2></section>
  <section class="deck" id="deckB"><h2>Deck B</h2></section>
  <div id="traffic"></div>
</main>
<script>
"use strict";
const COLORS = { 3:"#1f3fbf", 20:"#56c8ff", 93:"#29d36b", 72:"#ffe14a", 101:"#ff9a2e", 64:"#ff3b3b", 67:"#a259ff", 99:"#ff7ac8", 127:"#ffffff" };
let layout = null;
const ledEls = {};      // id -> [elements]
const potiDefaults = { "Tempo":64, "Crossfader":64, "Master":64, "Volume":64, "Bass/Fil":64 };

function api(path, body) {
  return fetch(path, { method:"POST", headers:{ "Content-Type":"application/json" }, body: JSON.stringify(body) })
    .then(r => r.ok ? r.json() : r.json().then(j => { throw new Error(j.error || r.status); }))
    .catch(e => addTraffic({ dir:"err", msg:{ error: String(e.message || e) } }));
}
function sendNote(el, vel) { return api("/api/sim/midi", { type:"noteon", channel:el.channel, number:el.controller, value:vel }); }
function sendCC(el, val) { return api("/api/sim/midi", { type:"cc", channel:el.channel, number:el.controller, value:val }); }

function label(el) {
  const fn = el.mappedTo ? el.mappedTo : "—";
  return el.name + '<span class="fn">' + fn + '</span>';
}
function regLed(id, node) { (ledEls[id] = ledEls[id] || []).push(node); }

function makeButton(el) {
  const b = document.createElement("button");
  b.type = "button";
  b.innerHTML = label(el);
  if(!el.mappedTo) b.classList.add("unmapped");
  b.title = el.id + " noteon (" + (el.mappedTo || "unmapped") + ")";
  const down = (ev) => { ev.preventDefault(); b.classList.add("pressed"); sendNote(el, 127); };
  const up = () => { if(!b.classList.contains("pressed")) return; b.classList.remove("pressed"); sendNote(el, 0); };
  b.addEventListener("pointerdown", down);
  b.addEventListener("pointerup", up);
  b.addEventListener("pointerleave", up);
  regLed(el.id, b);
  return b;
}

function makePoti(el) {
  const wrap = document.createElement("div");
  wrap.className = "ctl";
  const lab = document.createElement("label");
  lab.innerHTML = "<b>" + el.name + "</b><br>" + (el.mappedTo || "—");
  lab.title = el.id + " cc";
  const r = document.createElement("input");
  r.type = "range"; r.min = 0; r.max = 127; r.step = 1;
  const key = el.channel + "|" + el.controller;
  const start = (layout.potis && layout.potis[key] !== undefined) ? layout.potis[key] : (potiDefaults[el.name] !== undefined ? potiDefaults[el.name] : 0);
  r.value = start;
  const out = document.createElement("output");
  out.textContent = start;
  let last = Number(start);
  r.addEventListener("input", () => {
    const v = Number(r.value);
    out.textContent = v;
    if(v !== last) { last = v; sendCC(el, v); }
  });
  r.addEventListener("dblclick", () => { r.value = 64; r.dispatchEvent(new Event("input")); });
  wrap.append(lab, r, out);
  return wrap;
}

function makeJog(jogs, jogBtn, deckKey) {
  // Starlight: two jog CCs (top / outer ring); value 1 = clockwise, 127 = counter-clockwise
  const wrap = document.createElement("div");
  wrap.className = "jogwrap";
  const jog = document.createElement("div");
  jog.className = "jog";
  jog.title = "Jog " + jogs.map(j => j.id).join(", ") + " (" + (jogs[0] ? jogs[0].mappedTo : "") + ")";
  const mark = document.createElement("div");
  mark.className = "mark";
  jog.appendChild(mark);
  let angle = 0;
  let useIdx = 0;
  const step = (dir) => {
    if(!jogs.length) return;
    const el = jogs[useIdx] || jogs[0];
    angle += dir * 8;
    mark.style.transform = "rotate(" + angle + "deg)";
    sendCC(el, dir > 0 ? el.on : el.off);
  };
  jog.addEventListener("wheel", (ev) => { ev.preventDefault(); step(ev.deltaY < 0 ? 1 : -1); }, { passive:false });
  let dragA = null;
  const angOf = (ev) => { const r = jog.getBoundingClientRect(); return Math.atan2(ev.clientY - (r.top + r.height/2), ev.clientX - (r.left + r.width/2)) * 180 / Math.PI; };
  jog.addEventListener("pointerdown", (ev) => { if(ev.target.classList.contains("hub")) return; dragA = angOf(ev); jog.setPointerCapture(ev.pointerId); });
  jog.addEventListener("pointermove", (ev) => {
    if(dragA === null) return;
    let a = angOf(ev); let d = a - dragA;
    if(d > 180) d -= 360; if(d < -180) d += 360;
    while(Math.abs(d) >= 8) { const s = d > 0 ? 1 : -1; step(s); d -= s * 8; dragA += s * 8; }
  });
  jog.addEventListener("pointerup", () => { dragA = null; });
  if(jogBtn) {
    const hub = document.createElement("div");
    hub.className = "hub";
    hub.innerHTML = "JogBtn<br>" + (jogBtn.mappedTo || "—");
    hub.title = jogBtn.id + " noteon";
    hub.addEventListener("pointerdown", (ev) => { ev.stopPropagation(); sendNote(jogBtn, 127); });
    hub.addEventListener("pointerup", () => sendNote(jogBtn, 0));
    regLed(jogBtn.id, hub);
    jog.appendChild(hub);
  }
  const btns = document.createElement("div");
  btns.className = "jogbtns";
  const mk = (txt, dir) => { const b = document.createElement("button"); b.type = "button"; b.textContent = txt; b.addEventListener("click", () => step(dir)); return b; };
  btns.append(mk("▶ +1", 1), mk("◀ −1", -1));
  if(jogs.length > 1) {
    const sel = document.createElement("select");
    jogs.forEach((j, i) => { const o = document.createElement("option"); o.value = i; o.textContent = "cc " + j.id; sel.appendChild(o); });
    sel.addEventListener("change", () => { useIdx = Number(sel.value); });
    btns.appendChild(sel);
  }
  wrap.append(jog, btns);
  window["jog" + deckKey] = step;
  return wrap;
}

function renderDeck(part, root) {
  const els = layout.elements.filter(e => e.part === part);
  const by = (n) => els.filter(e => e.name === n);
  const used = new Set();
  const take = (arr) => { arr.forEach(e => used.add(e)); return arr; };

  const padRow = (names, title) => {
    const list = take(names.flatMap(by));
    if(!list.length) return;
    const h = document.createElement("div"); h.className = "hint"; h.textContent = title; root.appendChild(h);
    const g = document.createElement("div"); g.className = "pads";
    list.forEach(e => g.appendChild(makeButton(e)));
    root.appendChild(g);
  };
  padRow(["CBtn1","CBtn2","CBtn3","CBtn4"], "Pads — Hot Cue mode");
  padRow(["LBtn1","LBtn2","LBtn3","LBtn4"], "Pads — Loop mode");

  const modeRow = document.createElement("div"); modeRow.className = "row";
  take([...by("HotCue"), ...by("Loop")]).forEach(e => modeRow.appendChild(makeButton(e)));
  if(modeRow.children.length) root.appendChild(modeRow);

  root.appendChild(makeJog(take(els.filter(e => e.type === "Jog")), take(by("JogBtn"))[0], part));

  take(els.filter(e => e.type === "Poti")).forEach(e => root.appendChild(makePoti(e)));

  const tr = document.createElement("div"); tr.className = "row";
  take(["Shift","Sync","Cue","Play","Headphone","Vinyl"].flatMap(by)).forEach(e => tr.appendChild(makeButton(e)));
  els.filter(e => !used.has(e) && e.type === "Btn").forEach(e => tr.appendChild(makeButton(e)));
  root.appendChild(tr);
}

function renderCenter(root) {
  const els = layout.elements.filter(e => e.part === "G");
  const leds = els.filter(e => e.type === "Led");
  const lr = document.createElement("div"); lr.className = "row";
  leds.forEach(e => {
    const s = document.createElement("span"); s.className = "led"; s.title = e.id;
    const i = document.createElement("i");
    s.append(i, document.createTextNode(e.name));
    regLed(e.id, i);
    lr.appendChild(s);
  });
  root.appendChild(lr);
  els.filter(e => e.type === "Poti").forEach(e => root.appendChild(makePoti(e)));
  const br = document.createElement("div"); br.className = "row";
  els.filter(e => e.type === "Btn").forEach(e => br.appendChild(makeButton(e)));
  if(br.children.length) root.appendChild(br);
  const h = document.createElement("p"); h.className = "hint";
  h.textContent = "Labels show the function mapped in the Excel midimap (current layer). Double-click a slider to centre it.";
  root.appendChild(h);
}

function applyLed(id, vel) {
  (ledEls[id] || []).forEach(n => {
    if(n.tagName === "I") {
      n.style.background = vel ? (COLORS[vel] || "#ccc") : "#333";
      n.style.boxShadow = vel ? ("0 0 8px " + (COLORS[vel] || "#ccc")) : "none";
      return;
    }
    const el = layout.elements.find(e => e.id === id && e.type === "Btn");
    const lit = vel !== undefined && vel !== 0 && (!el || vel !== el.off);
    n.classList.toggle("lit", lit);
  });
}

function render() {
  Object.keys(ledEls).forEach(k => delete ledEls[k]);
  for(const id of ["deckA","center","deckB"]) {
    const s = document.getElementById(id);
    s.querySelectorAll(":scope > :not(h2)").forEach(n => n.remove());
  }
  renderDeck("A", document.getElementById("deckA"));
  renderCenter(document.getElementById("center"));
  renderDeck("B", document.getElementById("deckB"));
  Object.entries(layout.leds || {}).forEach(([id, v]) => applyLed(id, v));

  const p = document.getElementById("stPlug");
  p.textContent = layout.plugged ? "USB: plugged" : "USB: unplugged";
  p.className = "pill " + (layout.plugged ? "ok" : "bad");
  const m = document.getElementById("stMidi");
  m.textContent = !layout.controllerReady ? "Hercules: no controller" : (layout.midiOk ? "Hercules: MIDI open" : "Hercules: MIDI closed");
  m.className = "pill " + (layout.midiOk ? "ok" : "bad");
  document.getElementById("stLayer").textContent = "Layer " + (layout.layer + 1) + (layout.elements.length ? "" : " (midimap not loaded yet)");
  document.getElementById("plugBtn").textContent = layout.plugged ? "Unplug console" : "Plug console in";
}

function addTraffic(t) {
  const box = document.getElementById("traffic");
  const d = document.createElement("div");
  d.className = t.dir;
  const time = new Date(t.t || Date.now()).toLocaleTimeString();
  const m = t.msg || {};
  let txt;
  if(m.error) txt = "error: " + m.error;
  else if(m._type === "noteon") txt = "noteon ch=" + m.channel + " note=" + m.note + " vel=" + m.velocity;
  else if(m._type === "cc") txt = "cc     ch=" + m.channel + " cc=" + m.controller + " val=" + m.value;
  else txt = JSON.stringify(m);
  d.textContent = time + "  " + (t.dir === "in" ? "console → Hercules  " : t.dir === "out" ? "Hercules → console  " : "") + txt;
  box.appendChild(d);
  while(box.children.length > 300) box.removeChild(box.firstChild);
  box.scrollTop = box.scrollHeight;
}

document.getElementById("plugBtn").addEventListener("click", () => api("/api/sim/plug", { plugged: !layout.plugged }));
document.addEventListener("keydown", (ev) => {
  if(ev.target.tagName === "INPUT" || ev.target.tagName === "SELECT") return;
  const k = ev.key.toLowerCase();
  if(k === "a" && window.jogA) window.jogA(-1);
  if(k === "d" && window.jogA) window.jogA(1);
  if(k === "j" && window.jogB) window.jogB(-1);
  if(k === "l" && window.jogB) window.jogB(1);
});

const es = new EventSource("/api/sim/events");
es.addEventListener("layout", (e) => { layout = JSON.parse(e.data); render(); });
es.addEventListener("led", (e) => { const d = JSON.parse(e.data); if(layout) { layout.leds[d.id] = d.velocity; applyLed(d.id, d.velocity); } });
es.addEventListener("traffic", (e) => addTraffic(JSON.parse(e.data)));
es.onerror = () => { document.getElementById("stMidi").textContent = "Hercules not running?"; document.getElementById("stMidi").className = "pill bad"; };
</script>
</body>
</html>`;

module.exports = {
    backend, start, handleRequest, inject, setPlugged,
    setActive, isActive, onActiveChange, setControllerGetter,
    DEFAULT_PORT, DEVICE_NAME
};
