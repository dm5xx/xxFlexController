const easymidi = require('easymidi');

// MIDI backend: easymidi (real Starlight) or the browser simulator (starlightsim.js).
// - useBackend(b): force one backend (--sim, tests); no switching.
// - enableSimulatorFallback(sim): real console preferred; while it is missing from the MIDI
//   list the simulator is used, and the watchdog switches back when the real one appears.
let midiBackend = easymidi;
let realBackend = easymidi;
let simFallback = null;   // starlightsim module when the automatic fallback is on
const deviceElement = require("./deviceelement.js");
const readXlsxFile = require('read-excel-file/node');
const log = require("./logger.js");

// easymidi.getInputs() builds a new RtMidi input on every call; with no MIDI device at all
// RtMidi's WinMM initialize() then prints "MidiInWinMM::initialize: no MIDI input devices
// currently available." to stderr (native, not filterable) — every 3 s from the watchdog.
// One long-lived probe avoids that: getPortCount() re-queries midiInGetNumDevs() each call.
let midiProbe = null;
function listRealInputs()
{
    if(!midiProbe)
    {
        try { midiProbe = new (require('@julusian/midi').input)(); }
        catch(e) { return easymidi.getInputs(); }
    }
    let inputs = [];
    let n = midiProbe.getPortCount();
    for(let i = 0; i < n; i++)
    {
        // same duplicate numbering as easymidi.getInputs()
        let name = midiProbe.getPortName(i), numbered = name, counter = 0;
        while(inputs.includes(numbered))
            numbered = name + (++counter);
        inputs.push(numbered);
    }
    return inputs;
}

class controller {
    constructor(config, masteremit, publicdirname) // config.WindowsMidiName, config.MidimapFile
    {
        this.MasterEmitter = masteremit;
        this.Input = null;
        this.Output = null;
        this.MidiOk = false;
        this.UsingSim = false;

        this.OldCalledElement = new deviceElement();
        this.CurrentCalledElement = new deviceElement();

        this.Elements = [];
        this.Elements1 = [];
        this.CurrentLayerName = "Elements";
        this.Config = config;
        this.JogLastEmitMs = {}; // per-element send interval for Type "Jog" (JogCoolDown)
        this.JogPending = {};    // element id -> net ticks not yet sent (+ = clockwise)
        this.JogTimer = {};      // element id -> pending flush timer
        this.JogTickTimes = {};  // deck (Part) -> recent tick timestamps, for the turning speed

        this.openPorts(false);
        this.startMidiWatchdog();

        readXlsxFile('./'+publicdirname+'/'+config.MidimapFile, { sheet: "midimap"}).then((rows) => {
            for(let a=0; a < rows.length; a++)
            {
                let item = rows[a];
                this["Elements"].push(new deviceElement(item[0], item[1], item[2], item[3], item[4], item[5], item[6], item[7], item[8], item[9], item[10], item[11]));
            }
        }).catch((err) => {
            log.warn("Could not read midimap sheet: " + (err && err.message ? err.message : err));
        });

        readXlsxFile('./'+publicdirname+'/'+config.MidimapFile, { sheet: "midimap2"}).then((rows) => {
            for(let a=0; a < rows.length; a++)
            {
                let item = rows[a];
                this["Elements1"].push(new deviceElement(item[0], item[1], item[2], item[3], item[4], item[5], item[6], item[7], item[8], item[9], item[10], item[11]));
            }

            if(this.MidiOk)
                setTimeout(() => this.switchLedGreen(), 2000);
        }).catch((err) => {
            log.warn("Could not read midimap2 sheet: " + (err && err.message ? err.message : err));
        });
    }

    setCurrentLayer(layernr)
    {
        if(layernr==0)
            this.CurrentLayerName = "Elements";
        else
            this.CurrentLayerName = "Elements1";
    }

    static useBackend(backend)
    {
        midiBackend = backend || easymidi;
        realBackend = easymidi;
        simFallback = null;
    }

    // sim: the starlightsim module; real: optional stand-in for easymidi (tests)
    static enableSimulatorFallback(sim, real)
    {
        realBackend = real || easymidi;
        midiBackend = realBackend;
        simFallback = sim || null;
    }

    isDevicePresent(backend)
    {
        try
        {
            let b = backend || midiBackend;
            let inputs = (b === easymidi ? listRealInputs() : b.getInputs()) || [];
            return inputs.indexOf(this.Config.WindowsMidiName) >= 0;
        }
        catch(e)
        {
            return null; // unknown
        }
    }

    openWith(backend)
    {
        this.Input = new backend.Input(this.Config.WindowsMidiName);
        this.Output = new backend.Output(this.Config.WindowsMidiName);
        this.MidiOk = true;
        this.Input.on("message", (msg) => {
            log.debug(msg);
            this.handle(msg);
        });
    }

    openPorts(isReopen)
    {
        try
        {
            this.openWith(midiBackend);
            this.UsingSim = !!simFallback && midiBackend === simFallback.backend;
            if(isReopen)
                log.info("MIDI controller back: " + this.Config.WindowsMidiName + " — ports reopened");
            else
                log.info("MIDI connected: " + this.Config.WindowsMidiName);
            return true;
        }
        catch(err)
        {
            this.closeMidi();
            if(simFallback && midiBackend === realBackend)
                return this.openSimulator(err);
            if(!isReopen)
            {
                log.warn("MIDI not available (" + this.Config.WindowsMidiName + "): " + (err && err.message ? err.message : err));
                log.warn("Config editor still works — Hercules reopens the Starlight automatically when it is plugged in.");
            }
            else
                log.debug("MIDI reopen failed: " + (err && err.message ? err.message : err));
            return false;
        }
    }

    // No real Starlight: drive the browser simulator instead (switched back by the watchdog)
    openSimulator(why)
    {
        try
        {
            midiBackend = simFallback.backend;
            this.openWith(midiBackend);
            this.UsingSim = true;
            simFallback.setActive(true);
            log.warn("No Starlight found (" + (why && why.message ? why.message : "not in MIDI list") + ") — simulator active (Simulator tab in the browser UI). Plug in the console to switch back.");
            return true;
        }
        catch(err)
        {
            this.closeMidi();
            midiBackend = realBackend;
            log.debug("Simulator open failed: " + (err && err.message ? err.message : err));
            return false;
        }
    }

    // Real Starlight appeared while the simulator runs: close the simulator, open the console
    switchToReal()
    {
        this.closeMidi();
        midiBackend = realBackend;
        try
        {
            this.openWith(realBackend);
            this.UsingSim = false;
            simFallback.setActive(false);
            log.info("Starlight connected: " + this.Config.WindowsMidiName + " — simulator off");
            this.restoreLeds();
            return true;
        }
        catch(err)
        {
            this.closeMidi();
            log.debug("Starlight open failed, staying on the simulator: " + (err && err.message ? err.message : err));
            return this.openSimulator(err);
        }
    }

    // USB unplug / USB power management / hub reset: WinMM handles go stale and no
    // MIDI event is raised. Poll the port list and reopen when the device returns.
    startMidiWatchdog()
    {
        this.midiLostAt = 0;
        this.midiWatchdog = setInterval(() => {
            if(simFallback && this.UsingSim)
            {
                if(this.isDevicePresent(realBackend))
                    this.switchToReal();
                else if(this.MidiOk && this.isDevicePresent() === false)
                {
                    log.warn("Simulator: console unplugged — waiting for it (or a real Starlight)…");
                    this.closeMidi();
                }
                else if(!this.MidiOk && this.isDevicePresent())
                {
                    if(this.openPorts(true))
                        this.restoreLeds();
                }
                return;
            }
            let present = this.isDevicePresent();
            if(present === null)
                return;
            if(this.MidiOk && !present)
            {
                this.midiLostAt = Date.now();
                log.warn("MIDI controller '" + this.Config.WindowsMidiName + "' disappeared from the USB MIDI list (unplugged, USB reset or USB power saving). Waiting for it to return…");
                this.closeMidi();
                if(simFallback && this.openSimulator())
                    this.restoreLeds();
            }
            else if(!this.MidiOk && present)
            {
                let away = this.midiLostAt ? (" after " + ((Date.now() - this.midiLostAt) / 1000).toFixed(0) + " s") : "";
                if(this.openPorts(true))
                {
                    if(away)
                        log.info("MIDI controller was away" + away);
                    this.midiLostAt = 0;
                    this.restoreLeds();
                }
            }
        }, 3000);
        if(this.midiWatchdog.unref)
            this.midiWatchdog.unref();
    }

    // Re-send LED state after a reopen (device lost its LEDs on USB reset)
    restoreLeds()
    {
        try
        {
            this.switchLedGreen();
            (this[this.CurrentLayerName] || []).forEach((el) => {
                if(el.Type == "Btn" && el.State == 1)
                    this.switchLed(el);
            });
        }
        catch(e) {}
    }

    closeMidi()
    {
        try { if(this.Input) this.Input.close(); } catch(e) {}
        try { if(this.Output) this.Output.close(); } catch(e) {}
        this.Input = null;
        this.Output = null;
        this.MidiOk = false;
    }

    closePorts()
    {
        if(this.midiWatchdog)
            clearInterval(this.midiWatchdog);
        this.midiWatchdog = null;
        this.closeMidi();
    }
}

module.exports = controller; 