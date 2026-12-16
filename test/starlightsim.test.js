// Simulator backend drives the real controller code (midimap from public/hercules.xlsx).
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const sim = require("../starlightsim.js");
const Controller = require("../controller.js");
const Starlight = require("../djcontrollerstarlight.js");

function waitFor(cond, ms, what)
{
    return new Promise((resolve, reject) => {
        const t0 = Date.now();
        const iv = setInterval(() => {
            if(cond())
            {
                clearInterval(iv);
                resolve();
            }
            else if(Date.now() - t0 > ms)
            {
                clearInterval(iv);
                reject(new Error("timeout waiting for " + what));
            }
        }, 20);
    });
}

test("simulator: jog, button and LED round trip; unplug/replug is detected", async () => {
    Controller.useBackend(sim.backend);
    const em = new EventEmitter();
    const seen = [];
    em.on("ce", (elm) => seen.push({ id: elm.Id, fn: elm.MappedTo, state: elm.State }));
    const c = new Starlight({ WindowsMidiName: sim.DEVICE_NAME, MidimapFile: "hercules.xlsx", JogCoolDown: 0 }, em, "public");
    try
    {
        assert.strictEqual(c.MidiOk, true);
        await waitFor(() => c.Elements.length > 0 && c.Elements1.length > 0, 5000, "midimap");

        // Jog A clockwise -> vfo with State 1
        sim.inject({ _type: "cc", channel: 1, controller: 9, value: 1 });
        assert.deepStrictEqual(seen.pop(), { id: "1|9", fn: "vfo", state: 1 });

        // Pad CBtn1 deck A -> modes, LED lit back to the console
        sim.inject({ _type: "noteon", channel: 6, note: 0, velocity: 127 });
        assert.strictEqual(seen.pop().fn, "modes");
        sim.inject({ _type: "noteon", channel: 6, note: 0, velocity: 0 });

        const layout = await new Promise((resolve) => {
            const srv = sim.start({ port: 0, openBrowser: false, getController: () => c });
            srv.on("listening", async () => {
                const port = srv.address().port;
                const r = await fetch("http://127.0.0.1:" + port + "/api/sim/layout");
                const j = await r.json();
                const bad = await fetch("http://127.0.0.1:" + port + "/api/sim/midi", { method: "POST", body: JSON.stringify({ type: "cc", channel: 99, number: 1, value: 1 }) });
                assert.strictEqual(bad.status, 400);
                srv.close();
                resolve(j);
            });
        });
        assert.strictEqual(layout.leds["6|0"], 127, "LED state reported to the UI");
        assert.ok(layout.elements.some((e) => e.mappedTo === "center"));

        // USB loss and return (watchdog polls every 3 s)
        sim.setPlugged(false);
        await waitFor(() => c.MidiOk === false, 5000, "loss detected");
        sim.setPlugged(true);
        await waitFor(() => c.MidiOk === true, 5000, "reopen");
        sim.inject({ _type: "cc", channel: 2, controller: 9, value: 127 });
        assert.deepStrictEqual(seen.pop(), { id: "2|9", fn: "vfo", state: 127 });
    }
    finally
    {
        c.closePorts();
        Controller.useBackend(null);
    }
});

// Stand-in for easymidi: a "real" console that can be plugged in and out
function fakeRealBackend(name)
{
    const state = { present: false };
    class Port extends EventEmitter
    {
        constructor(n)
        {
            super();
            if(!state.present || n !== name)
                throw new Error("No MIDI device '" + n + "'");
        }
        send() {}
        close() {}
    }
    return { state, backend: { getInputs: () => state.present ? [name] : [], getOutputs: () => state.present ? [name] : [], Input: Port, Output: Port } };
}

test("fallback: no real Starlight -> simulator active; real plugged in -> switch back; unplugged -> simulator again", async () => {
    const real = fakeRealBackend(sim.DEVICE_NAME);
    Controller.enableSimulatorFallback(sim, real.backend);
    sim.setActive(false);
    sim.setPlugged(true);
    const c = new Starlight({ WindowsMidiName: sim.DEVICE_NAME, MidimapFile: "hercules.xlsx", JogCoolDown: 0 }, new EventEmitter(), "public");
    try
    {
        assert.strictEqual(c.MidiOk, true);
        assert.strictEqual(c.UsingSim, true);
        assert.strictEqual(sim.isActive(), true);

        real.state.present = true;
        await waitFor(() => c.UsingSim === false, 5000, "switch to real console");
        assert.strictEqual(c.MidiOk, true);
        assert.strictEqual(sim.isActive(), false);

        real.state.present = false;
        await waitFor(() => c.UsingSim === true && c.MidiOk === true, 8000, "fall back to simulator");
        assert.strictEqual(sim.isActive(), true);
    }
    finally
    {
        c.closePorts();
        Controller.useBackend(null);
        sim.setActive(false);
    }
});

test("editor serves the simulator and reports its state for the Simulator tab", async () => {
    const editor = require("../configeditor.js");
    const srv = editor.start({ port: 0, openBrowser: false, fatal: false });
    await new Promise((r) => srv.on("listening", r));
    const base = "http://127.0.0.1:" + srv.address().port;
    try
    {
        sim.setActive(false);
        assert.deepStrictEqual((await (await fetch(base + "/api/sim/status")).json()).active, false);
        sim.setActive(true);
        assert.deepStrictEqual((await (await fetch(base + "/api/sim/status")).json()).active, true);
        const page = await (await fetch(base + "/sim/")).text();
        assert.ok(page.includes("DJControl Starlight — simulator"));
        const html = await (await fetch(base + "/")).text();
        assert.ok(html.includes('id="tabBtnSimulator" hidden'));
        assert.ok(html.includes("function watchSimulator()"));
    }
    finally
    {
        sim.setActive(false);
        srv.close();
    }
});

test("jog: no tick is lost with JogCoolDown, ticks are summed, speed is measured per deck", async () => {
    Controller.useBackend(sim.backend);
    sim.setPlugged(true);
    const em = new EventEmitter();
    const seen = [];
    em.on("ce", (elm) => { if(elm.MappedTo === "vfo") seen.push({ state: elm.State, ticks: elm.Ticks, speed: elm.Speed }); });
    const c = new Starlight({ WindowsMidiName: sim.DEVICE_NAME, MidimapFile: "hercules.xlsx", JogCoolDown: 100 }, em, "public");
    try
    {
        await waitFor(() => c.Elements.length > 0, 5000, "midimap");
        for(let i = 0; i < 10; i++)
            sim.inject({ _type: "cc", channel: 1, controller: 10, value: 1 });   // top touched
        sim.inject({ _type: "cc", channel: 1, controller: 10, value: 127 });     // one back
        await waitFor(() => seen.reduce((n, e) => n + (e.state === 1 ? e.ticks : -e.ticks), 0) === 9, 2000, "all ticks delivered");
        assert.strictEqual(seen.length, 2, "first tick at once, rest summed into one send");
        assert.ok(seen[1].speed >= 40, "speed in ticks/s measured");
    }
    finally
    {
        c.closePorts();
        Controller.useBackend(null);
    }
});
