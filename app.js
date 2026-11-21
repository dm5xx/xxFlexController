var Controller = null;

const crashguard = require("./crashguard.js");
crashguard.install();

const fs = require("fs");
const path = require("path");

// Load JSON from process.cwd() so pkg EXE works with dist/public next to the binary
function loadConfigJson(relPath)
{
    const full = path.join(process.cwd(), relPath);
    return JSON.parse(fs.readFileSync(full, "utf8"));
}

// Browser config UI (no MIDI / radio): node app.js --editor
if(process.argv.includes("--editor") || process.argv.includes("--edit-config"))
{
    let editorPort = 5555;
    try
    {
        const g = loadConfigJson(path.join("public", "global.json"));
        if(g.JsonEditorPort != null && Number(g.JsonEditorPort) > 0)
            editorPort = Number(g.JsonEditorPort);
    }
    catch(e) {}
    require("./configeditor.js").start({
        port: editorPort
    });
    return;
}

var configdir = "public";
let Global;
try
{
    Global = loadConfigJson(path.join(configdir, "global.json"));
}
catch(err)
{
    console.error("Failed to load public/global.json");
    crashguard.holdOpen(err);
    return;
}

if(Global.JsonEditor === undefined)
    Global.JsonEditor = true;

if(Global.JsonEditorPort === undefined)
    Global.JsonEditorPort = 5555;

if(Global.Debug === undefined)
    Global.Debug = false;

if(Global.OverlayText === undefined)
    Global.OverlayText = "";

if(Global.OverlayTime === undefined)
    Global.OverlayTime = 4;

// Capture console for browser terminal (before first log lines)
require("./consolebridge.js").install();

if(Global.publicdirnum !== undefined && Global.publicdirnum > 0)
    configdir = configdir+Global.publicdirnum;

let Config;
try
{
    Config = loadConfigJson(path.join(configdir, "config"+Global.default+".json"));
}
catch(err)
{
    console.error("Failed to load config"+Global.default+".json");
    crashguard.holdOpen(err);
    return;
}

if(Config.JogCoolDown === undefined)
    Config.JogCoolDown = 100;

const log = require("./logger.js");
log.setDebug(Global.Debug);

let defaults;
try
{
    defaults = loadConfigJson(path.join(configdir, "defaults.json")); //    "RitFreq" : [70,7]
}
catch(err)
{
    console.error("Failed to load defaults.json");
    crashguard.holdOpen(err);
    return;
}

if(defaults.RitFreq === undefined)
    defaults.RitFreq = [5000,1000];

const FlexDominator = require("./flexdominator.js");
const EventEmitter = require('node:events');
const xxFlexRadio = require("./xxflexradio.js");

if(Config.WindowsMidiName == "DJControl Starlight")
    Controller = require("./djcontrollerstarlight.js");
else {
    Controller = require("./djcontrollerstarlight.js"); // starlight will be default
}

const masterEmitter = new EventEmitter();
const flexDominator = new FlexDominator(masterEmitter, defaults);

Global.InConfigMode = false;
Global.Layer = 0;

log.info(Global.OverlayText && String(Global.OverlayText).trim()
    ? String(Global.OverlayText).trim()
    : "Hercules");
if(Global.Debug)
    log.info("Debug logging enabled");

// Browser editor first — works even without MIDI controller or Flex online
if(Global.JsonEditor)
{
    require("./configeditor.js").start({
        fatal: false,
        port: Global.JsonEditorPort
    });
    log.info("JSON config editor on http://127.0.0.1:"+Global.JsonEditorPort+"/ (JsonEditor)");
}
else
    log.info("JSON config editor off (set JsonEditor true in public/global.json to enable)");

var xxFlex = null;
var controller = null;

try
{
    xxFlex = new xxFlexRadio(Config, defaults, masterEmitter);
}
catch(err)
{
    log.warn("FlexRadio init failed — editor still available: " + (err && err.message ? err.message : err));
    xxFlex = null;
}

try
{
    controller = new Controller(Config, masterEmitter, configdir);
}
catch(err)
{
    log.warn("MIDI controller init failed — editor still available: " + (err && err.message ? err.message : err));
    controller = null;
}

if(!xxFlex || !controller || (controller && controller.MidiOk === false))
{
    log.warn("Running without full hardware. Edit configs in the browser, then restart with Starlight + Flex/GUI available.");
}

function withController(fn)
{
    if(!controller)
        return;
    try { fn(controller); } catch(e) { log.debug(e); }
}

function withFlex(fn)
{
    if(!xxFlex)
        return;
    try { fn(xxFlex); } catch(e) { log.debug(e); }
}

masterEmitter.on("ce", function (elm)
{
    try
    {
        if(!Global.InConfigMode)
        {
            if(flexDominator[elm.MappedTo]=== undefined)
                log.debug("Key "+elm.Id+" not mapped to function");
            else if(xxFlex)
                xxFlex.fire(flexDominator[elm.MappedTo](elm, xxFlex));
        }
        else
        {
            switch(elm.Id)
            {
                case "7|0":
                    switchToConfig(1, elm);
                    break;
                case "7|1":
                    switchToConfig(2, elm);
                    break;
                case "7|2":
                    switchToConfig(3, elm);
                    break;

                case "7|3":
                    switchToConfig(4, elm);
                    break;

                case "7|16":
                    switchToConfig(5, elm);
                    break;

                case "7|17":
                    switchToConfig(6, elm);
                    break;

                case "7|18":
                    switchToConfig(7, elm);
                    break;

                case "7|19":
                    switchToConfig(8, elm);
                    break;
            }
        }
    }
    catch(error)
    {
        log.warn("Method not found");
        return;
    }

    // 3 is handled as a basefunctionality in djcontroller class
    if(elm.BtnTyp == 2)
        setTimeout(() => withController((c) => c.switchLedOff(elm.Id)), 500);
    else if(elm.BtnTyp == 4)
        setTimeout(() => withController((c) => c.setElementandLedOff(elm.Id)), 500);
});

masterEmitter.on("ct", function (freq)
{
    withFlex((fx) => fx.fire("display pan s "+ fx.DisplayPan.StreamId + " center="+freq));
});

masterEmitter.on("cptt", function (sl, sli, sta)
{
    withFlex((fx) =>
    {
        if(fx["Slice"+sl] && fx["Slice"+sl].tx==0)
            fx.fire("slice s "+sli+" tx=1");
        fx.fire("xmit "+sta);
    });
});


masterEmitter.on("def", function (freq, mod)
{
    withFlex((fx) =>
    {
        fx.fire("slice r "+fx.SliceNumbs[0]);
        fx.fire("slice r "+fx.SliceNumbs[1]);
        fx.SliceNumbs = [];

        fx.fire("slice create freq="+(freq) +" ant=ANT1 mode="+mod);
        fx.fire("slice create freq="+(freq+0.005) +" ant=ANT1 mode="+mod);

        fx.fire("slice t 0 "+(freq+0.001));
        fx.fire("slice t 1 "+(freq+0.006));
    });
});

masterEmitter.on("con", function ()
{
    if(Global.InConfigMode)
        Global.InConfigMode = false;
    else
    {
        Global.InConfigMode = true;
        withController((c) => c.switchLedPurple());
    }
});

masterEmitter.on("connected", function ()
{
    withController((c) => c.switchLedGreen());
});

masterEmitter.on("error", function ()
{
    withController((c) => c.switchLedRed());
});

masterEmitter.on("responseList", function (item)
{
    log.debug(item);
});

masterEmitter.on("tgl", function (elm)
{
    if(Global.Layer==0)
    {
        Global.Layer = 1;
        if(elm.State==0)
        {
            elm.State = 1;
            withController((c) => c.switchLed(elm));
        }
    }
    else
    {
        Global.Layer = 0;
        if(elm.State==1)
        {
            elm.State = 0;
            withController((c) => c.switchLed(elm));
        }
    }
    withController((c) => c.setCurrentLayer(Global.Layer));
});

var wasSingle = false;

masterEmitter.on("fadeSO2R", function (flx, mode, a, b)
{
    withFlex((fx) =>
    {
        if(mode < 2)
        {
            wasSingle = true;
            fx.fire("audio client "+ flx.client_handle + " slice "+ a +" pan 50");
            fx.fire("audio client "+ flx.client_handle + " slice "+ b +" pan 50");

            if(mode==0)
            {
                fx.fire("audio client "+ flx.client_handle + " slice "+ a +" mute 0");
                fx.fire("audio client "+ flx.client_handle + " slice "+ b +" mute 1");
                return;
            }
            else if(mode==1)
            {
                fx.fire("audio client "+ flx.client_handle + " slice "+ a +" mute 1");
                fx.fire("audio client "+ flx.client_handle + " slice "+ b +" mute 0");
                return;
            }
        }
        else if(wasSingle==true)
        {
            fx.fire("audio client "+ flx.client_handle + " slice "+ a +" mute 0");
            fx.fire("audio client "+ flx.client_handle + " slice "+ b +" mute 0");

            fx.fire("audio client "+ flx.client_handle + " slice "+ a +" pan 0");
            fx.fire("audio client "+ flx.client_handle + " slice "+ b +" pan 100");
            wasSingle = false;
        }
    });
});

masterEmitter.on("fadeSO2RMix", function (flx, mode, a, b)
{
    withFlex((fx) =>
    {
        if(mode < 2)
        {
            wasSingle = true;
            fx.fire("audio client "+ flx.client_handle + " slice "+ a +" pan 50");
            fx.fire("audio client "+ flx.client_handle + " slice "+ b +" pan 50");

            if(mode==0)
            {
                fx.fire("audio client "+ flx.client_handle + " slice "+ a +" mute 0");
                fx.fire("audio client "+ flx.client_handle + " slice "+ b +" mute 1");
                return;
            }
            else if(mode==1)
            {
                fx.fire("audio client "+ flx.client_handle + " slice "+ a +" mute 1");
                fx.fire("audio client "+ flx.client_handle + " slice "+ b +" mute 0");
                return;
            }
        }
        else if(wasSingle==true)
        {
            fx.fire("audio client "+ flx.client_handle + " slice "+ a +" mute 0");
            fx.fire("audio client "+ flx.client_handle + " slice "+ b +" mute 0");

            fx.fire("audio client "+ flx.client_handle + " slice "+ a +" pan 30");
            fx.fire("audio client "+ flx.client_handle + " slice "+ b +" pan 70");

            wasSingle = false;
        }
    });
});

function switchToConfig(nr, elm)
{
    if(nr>Global.configs)
        return;

    log.info("Switching to config "+nr);

    withFlex((fx) => fx.disconnect());
    withController((c) => c.closePorts());

    Config = loadConfigJson(path.join(configdir, "config"+nr+".json"));
    if(Config.JogCoolDown === undefined)
        Config.JogCoolDown = 100;

    log.info("I am controlling Flex @ "+Config.FlexIP+" now");

    setTimeout((elm, em) => {
        try { xxFlex = new xxFlexRadio(Config, defaults, em); }
        catch(err) { log.warn("Flex init after config switch failed: " + err.message); xxFlex = null; }
        try { controller = new Controller(Config, em, configdir); }
        catch(err) { log.warn("MIDI init after config switch failed: " + err.message); controller = null; }
        Global.InConfigMode = false;
        setTimeout(() => {
            withController((c) => c.switchLedOff(elm.Id));
        },3000);
    }, 1000, elm, masterEmitter);

}
