/**
 * Tee process stdout/stderr into a ring buffer + EventEmitter for the browser terminal.
 */
const { EventEmitter } = require("events");
const fs = require("fs");

const MAX_LINES = 2500;
const bus = new EventEmitter();
bus.setMaxListeners(50);

const lines = [];
let installed = false;
let outPartial = "";
let errPartial = "";

function pushLine(stream, text)
{
    if(text === "")
        return;
    const entry = { t: Date.now(), stream, text };
    lines.push(entry);
    if(lines.length > MAX_LINES)
        lines.splice(0, lines.length - MAX_LINES);
    bus.emit("line", entry);
    writeFileLine(entry);
}

// ---- optional persistent log file (hercules.log, rotated at 2 MB) ----
// At most MAX_LOG_FILES files: hercules.log + .1 … .4 (.4 = oldest, deleted on the next rotation)
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const MAX_LOG_FILES = 5;
let logFile = null;
let logBytes = 0;

function pad(n, w) { return String(n).padStart(w || 2, "0"); }

function stamp(t)
{
    const d = new Date(t);
    return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate())+" "+pad(d.getHours())+":"+pad(d.getMinutes())+":"+pad(d.getSeconds())+"."+pad(d.getMilliseconds(), 3);
}

function rotateLogs(file)
{
    try { fs.unlinkSync(file + "." + (MAX_LOG_FILES - 1)); } catch(e) {}
    for(let i = MAX_LOG_FILES - 2; i >= 1; i--)
    {
        try { fs.renameSync(file + "." + i, file + "." + (i + 1)); } catch(e) {}
    }
    try { fs.renameSync(file, file + ".1"); } catch(e) {}
}

function writeFileLine(entry)
{
    if(!logFile)
        return;
    try
    {
        const line = stamp(entry.t)+(entry.stream === "err" ? " ! " : "   ")+entry.text+"\r\n";
        if(logBytes + line.length > MAX_LOG_BYTES)
        {
            rotateLogs(logFile);
            logBytes = 0;
        }
        fs.appendFileSync(logFile, line);
        logBytes += line.length;
    }
    catch(e)
    {
        logFile = null; // read-only folder etc.: keep running without file log
    }
}

function enableFileLog(file)
{
    logFile = file;
    try { logBytes = fs.statSync(file).size; } catch(e) { logBytes = 0; }
    writeFileLine({ t: Date.now(), stream: "out", text: "----- Hercules started (pid "+process.pid+") -----" });
}

function ingest(chunk, stream)
{
    const str = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    if(stream === "err")
    {
        errPartial += str;
        const parts = errPartial.split(/\r?\n/);
        errPartial = parts.pop() || "";
        for(const p of parts)
            pushLine("err", p);
    }
    else
    {
        outPartial += str;
        const parts = outPartial.split(/\r?\n/);
        outPartial = parts.pop() || "";
        for(const p of parts)
            pushLine("out", p);
    }
}

function install()
{
    if(installed)
        return;
    installed = true;

    const origOut = process.stdout.write.bind(process.stdout);
    const origErr = process.stderr.write.bind(process.stderr);

    process.stdout.write = function(chunk, encoding, cb)
    {
        try { ingest(chunk, "out"); } catch(e) {}
        return origOut(chunk, encoding, cb);
    };

    process.stderr.write = function(chunk, encoding, cb)
    {
        try { ingest(chunk, "err"); } catch(e) {}
        return origErr(chunk, encoding, cb);
    };
}

function getHistory()
{
    return lines.slice();
}

function subscribe(listener)
{
    bus.on("line", listener);
    return () => bus.off("line", listener);
}

module.exports = { install, getHistory, subscribe, bus, enableFileLog, rotateLogs, MAX_LOG_FILES };
