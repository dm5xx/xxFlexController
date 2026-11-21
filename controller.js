const easymidi = require('easymidi');
const deviceElement = require("./deviceelement.js");
const readXlsxFile = require('read-excel-file/node');
const log = require("./logger.js");

class controller {
    constructor(config, masteremit, publicdirname) // config.WindowsMidiName, config.MidimapFile
    {
        this.MasterEmitter = masteremit;
        this.Input = null;
        this.Output = null;
        this.MidiOk = false;

        this.OldCalledElement = new deviceElement();
        this.CurrentCalledElement = new deviceElement();

        this.Elements = [];
        this.Elements1 = [];
        this.CurrentLayerName = "Elements";
        this.Config = config;
        this.JogLastEmitMs = {}; // per-element throttle for Type "Jog" (JogCoolDown)

        try
        {
            this.Input = new easymidi.Input(config.WindowsMidiName);
            this.Output = new easymidi.Output(config.WindowsMidiName);
            this.MidiOk = true;
            this.Input.on("message", (msg) => {
                log.debug(msg);
                this.handle(msg);
            });
            log.info("MIDI connected: " + config.WindowsMidiName);
        }
        catch(err)
        {
            this.Input = null;
            this.Output = null;
            this.MidiOk = false;
            log.warn("MIDI not available (" + config.WindowsMidiName + "): " + (err && err.message ? err.message : err));
            log.warn("Config editor still works — connect the Starlight and restart when ready.");
        }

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

    closePorts()
    {
        try { if(this.Input) this.Input.close(); } catch(e) {}
        try { if(this.Output) this.Output.close(); } catch(e) {}
        this.MidiOk = false;
    }
}

module.exports = controller; 