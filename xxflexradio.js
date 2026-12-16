const { Radio } = require('flexradio-js/Radio');
const os = require('os');
const cp = require('child_process');
const log = require("./logger.js");

class xxFlexRadio extends Radio{
    constructor(con, defconf, emitt) 
    {
        super({ip: con.FlexIP, port: con.FlexPort});

        this.IP = con.FlexIP;
        this.ConfigX = con;

        this.Port = con.FlexPort;

        this.Slice0 = {};
        this.Slice1 = {};
        this.DisplayPan = {};

        this.CWFilter = defconf.CWFilter;
        this.Filter = defconf.Filter;
        this.PanBW = defconf.PanBW;        
        this.MasterEmitter = emitt;

        // Local MultiFlex: only follow SmartSDR/AetherSDR on THIS PC (by discovery IP / host / station)
        this.localIpv4s = this.collectLocalIpv4s();
        this.localHostname = (os.hostname() || "").toLowerCase();
        this.computerName = (process.env.COMPUTERNAME || os.hostname() || "");
        this.discoveryByHandle = {}; // normalized handle -> { ip, host, program, station }
        // Radio sends program and station in separate client status lines; merge per handle
        this.clientInfoByHandle = {};
        this.clientInfoLogged = {};
 
        // Connection supervision (see connectionLost / startLinkWatchdog)
        this.disposed = false;
        this.reconnectTimer = null;
        this.reconnectAttempt = 0;
        this.lastRxAt = 0;
        this.connectedAt = 0;
        this.connectStartedAt = 0;
        this.lastSentCmd = "";
        this.lastSocketError = null;
        this.droppedWhileOffline = 0;
        this.lostAt = 0;
        // slice number -> normalized owner handle (from client_handle in slice status)
        this.sliceOwner = {};

        this.on('connected', function() {
            const reconnect = this.everConnected;
            this.everConnected = true;
            this.reconnectLogAt = 0;
            this.reconnectAttempt = 0;
            this.connectedAt = Date.now();
            this.lastRxAt = Date.now();
            if(reconnect)
            {
                let offline = this.lostAt ? ((Date.now() - this.lostAt) / 1000).toFixed(1) + " s" : "?";
                log.info("Reconnected to radio after "+offline+(this.droppedWhileOffline ? (" ("+this.droppedWhileOffline+" controller commands dropped while offline)") : "")+" — restoring GUI bind and subscriptions");
                this.droppedWhileOffline = 0;
                this.MasterEmitter.emit("connected");
                this.restoreAfterReconnect();
                return;
            }
            log.info('connected to radio');
            this.MasterEmitter.emit("connected");
            setTimeout(() => {
                if(this.disposed)
                    return;
                this.fire("sub client all");
                if(this.GuiFixedID !== undefined && this.GuiFixedID != "")
                {
                    this.bindToGuiClient(this.GuiFixedID, this.GuiProgram || "fixed");
                }
                else
                {
                    log.info("Local GUI auto-select: waiting for SmartSDR/AetherSDR on this PC ("+[...this.localIpv4s].join(", ")+")...");
                }
                this.fire("sub radio all");
            },2000);
        });

        // Replaced by the bound GUI's station (adoptGuiClientHandle); not configurable
        this.Station = this.computerName.replace(String.fromCharCode(32), String.fromCharCode(127)); 
        
        // Optional overrides only — empty = full auto (local GUI discovery)
        this.GuiFixedID = "";
        if(this.ConfigX.GuiClientID !== undefined && this.ConfigX.GuiClientID != "")
            this.GuiFixedID = this.ConfigX.GuiClientID;

        this.ConfiguredSmartSDRClientID = (this.ConfigX.SmartSDRClientID !== undefined) ? this.ConfigX.SmartSDRClientID : "";
        this.ConfiguredAetherSDRClientID = (this.ConfigX.AetherSDRClientID !== undefined) ? this.ConfigX.AetherSDRClientID : "";

        this.KnownGuiClients = [];
        if(this.ConfiguredSmartSDRClientID != "")
            this.KnownGuiClients.push({ id: this.ConfiguredSmartSDRClientID, label: "SmartSDR" });
        if(this.ConfiguredAetherSDRClientID != "")
            this.KnownGuiClients.push({ id: this.ConfiguredAetherSDRClientID, label: "AetherSDR" });

        this.GuiProgram = "";
        if(this.ConfigX.GuiProgram !== undefined && this.ConfigX.GuiProgram != "")
            this.GuiProgram = this.ConfigX.GuiProgram;

        this.GuiClientID = this.GuiFixedID;
        this.SmartSDRClientID = this.GuiClientID;
        this.ActiveGuiLabel = "";

        this.ClientHandle = "";
        this.SliceNumbs = [];
        this.IsInit = false;
        this.initTemp = [];
        this.pendingGuiResync = false;
        this.everConnected = false;
        this.reconnectLogAt = 0;

        // UDP discovery binds port 4992 (same as SmartSDR/AetherSDR). On some Windows 10
        // setups that steals/breaks the GUI's discovery socket and the GUI window closes
        // if it was started first. Local GUI bind works via TCP client status (station/
        // program/host) without discovery — enable only when needed for MultiFlex IP filter.
        this.FlexDiscovery = (con.FlexDiscovery === true || con.FlexDiscovery === "true");
        if(this.FlexDiscovery)
            this.startDiscoveryListener();
        else
            log.debug("Flex UDP discovery off (default) — local GUI via TCP status only");

        log.info("This PC: "+this.computerName+" ("+([...this.localIpv4s].join(", ") || "no IPv4")+")");

        // GUI programs on THIS PC with a TCP session to the radio (null = unknown / not Windows)
        this.localGuiFamilies = null;
        this.ambiguousGuiWarned = "";
        this.startLocalGuiProbe();

        this.on('status', function(status) {
            // capture asynchronous status messages
            //console.log('received status: ' + JSON.stringify(status));
            clearTimeout(this.TimeOutId);

            this.trackSliceOwner(status);

            // Always watch GUI clients (even during slice init) for MultiFlex bind + handle
            this.handleGuiClientStatus(status);
            
            if(!this.IsInit)
            {
                this.InitTimeout = this.startInitTimeout();

                if(status.payload !== undefined)
                {
                    this.initTemp.push(status);
                }
                return;
            }

            try
            {
                if(status.topic.startsWith("slice/"))
                {
                    this.applySliceStatus(status);
                }
            }
            catch(err)
            {
                if(status.topic.startsWith("slice/") && status.payload !== undefined && status.payload.RF_frequency !== undefined)
                {
                    this.applySliceStatus(status);
                }
            }
        });
                
        // Socket/UDP errors: only log here. The reconnect is driven by the library's
        // 'disconnected' (tcp) event, which always follows a TCP error ('close').
        // NOTE: flexradio-js 1.1.0 never emits 'close' — the old handler never ran,
        // so a clean close by the radio left Hercules dead until restart.
        this.on('error', function(error) {
            let e = (error && error.error !== undefined) ? error.error : error;
            this.lastSocketError = e;
            let code = (e && e.code) ? e.code : "";
            let msg = (e && e.message) ? e.message : String(e);
            if(this.disposed)
                return;
            this.logReconnect("Flex socket error "+(code ? code+" " : "")+"("+msg+")");
        });

        this.on('disconnected', function(kind) {
            if(kind !== 'tcp')
                return;
            this.connectionLost();
        });

        // Radio messages (M<num>|text): severity in bits 24-25
        this.on('message', function(m) {
            if(m === undefined)
                return;
            let num = parseInt(m.message_id, 16);
            let sev = isNaN(num) ? 0 : ((num >> 24) & 0x3);
            let txt = "Radio message ["+["info","warning","error","fatal"][sev]+"] "+m.payload;
            if(sev >= 1)
                log.warn(txt);
            else
                log.info(txt);
        });

        this.connect();
        this.fire("sub slice all");
        this.fire("sub pan all");
        this.fire("sub radio all");
        this.startLinkWatchdog();
    }

    // ---- Connection supervision -------------------------------------------------

    connect()
    {
        if(this.disposed)
            return;
        this.connectStartedAt = Date.now();
        super.connect();
        this.attachSocketDiagnostics();
    }

    // Own listeners on the library's socket: why did it close, keepalive, last rx
    attachSocketDiagnostics()
    {
        let sock = this.connection;
        if(!sock || sock.__herculesDiag)
            return;
        sock.__herculesDiag = true;
        try { sock.setKeepAlive(true, 10000); } catch(e) {}
        try { sock.setNoDelay(true); } catch(e) {}
        sock.on('data', () => { this.lastRxAt = Date.now(); });
        sock.on('end', () => { sock.__herculesEnd = true; });
        sock.on('close', (hadError) => { sock.__herculesHadError = !!hadError; });
    }

    describeLoss()
    {
        let sock = this.connection;
        let now = Date.now();
        let parts = [];
        if(sock && sock.__herculesWatchdog)
            parts.push("watchdog: "+sock.__herculesWatchdog);
        else if(sock && sock.__herculesEnd)
            parts.push("radio closed the connection (TCP FIN)");
        else if(this.lastSocketError)
            parts.push("socket error "+((this.lastSocketError.code || "")+" "+(this.lastSocketError.message || this.lastSocketError)).trim());
        else
            parts.push("connection reset/closed without error");
        if(this.connectedAt)
            parts.push("was up "+((now - this.connectedAt) / 1000).toFixed(0)+" s");
        if(this.lastRxAt)
            parts.push("last data from radio "+((now - this.lastRxAt) / 1000).toFixed(1)+" s ago");
        if(this.lastSentCmd)
            parts.push("last command '"+this.lastSentCmd+"'");
        return parts.join(", ");
    }

    connectionLost()
    {
        if(this.disposed)
            return;
        let wasUp = this.connectedAt > 0;
        if(wasUp)
        {
            this.lostAt = Date.now();
            log.warn("Flex connection lost — "+this.describeLoss()+". Reconnecting automatically…");
            this.MasterEmitter.emit("error");
        }
        else
        {
            this.logReconnect("Flex connect failed — "+this.describeLoss()+" — retrying…");
        }
        this.connectedAt = 0;
        this.lastSocketError = null;
        this.scheduleReconnect();
    }

    scheduleReconnect()
    {
        if(this.disposed || this.reconnectTimer)
            return;
        // 1 s, 2 s, 4 s, 8 s, then every 10 s
        let delay = Math.min(10000, 1000 * Math.pow(2, this.reconnectAttempt));
        this.reconnectAttempt++;
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            if(this.disposed)
                return;
            if(this.getConnectionState() !== 'disconnected')
                return;
            this.connect();
        }, delay);
    }

    // Detect half-open / stalled connections: ping every 5 s, force reconnect if the
    // radio stays silent for 20 s or the connect handshake hangs.
    startLinkWatchdog()
    {
        this.linkWatchdog = setInterval(() => {
            if(this.disposed)
                return;
            let state = this.getConnectionState();
            let now = Date.now();
            if(state === 'connected')
            {
                if(this.lastRxAt && (now - this.lastRxAt) > 20000)
                {
                    this.forceReconnect("no data from radio for "+((now - this.lastRxAt) / 1000).toFixed(0)+" s (ping unanswered)");
                    return;
                }
                this.send("ping", () => {});
            }
            else if(state === 'connecting' && this.connectStartedAt && (now - this.connectStartedAt) > 20000)
            {
                this.forceReconnect("connect handshake did not finish within 20 s");
            }
        }, 5000);
        if(this.linkWatchdog.unref)
            this.linkWatchdog.unref();
    }

    forceReconnect(why)
    {
        let sock = this.connection;
        if(!sock)
            return;
        sock.__herculesWatchdog = why;
        try { sock.destroy(); } catch(e) {}
    }

    // After a reconnect the radio gave us a new handle and forgot our subscriptions/bind.
    // Keep slice state so the controller keeps working with minimal interruption.
    restoreAfterReconnect()
    {
        this.clientInfoByHandle = {};
        this.clientInfoLogged = {};
        this.sliceOwner = {};
        this.fire("sub client all");
        this.fire("sub slice all");
        this.fire("sub pan all");
        this.fire("sub radio all");
        if(this.GuiClientID != "")
            this.fire("client bind client_id="+this.GuiClientID);

        // GUI may have gone away while we were offline (no disconnect status seen)
        setTimeout(() => {
            if(this.disposed || this.getConnectionState() !== 'connected')
                return;
            if(this.ClientHandle == "")
                return;
            if(this.clientInfoByHandle[this.normalizeHandle(this.ClientHandle)] !== undefined)
            {
                log.info("GUI bind restored ("+(this.ActiveGuiLabel || this.GuiClientID)+", handle "+this.ClientHandle+")");
                return;
            }
            log.warn("GUI handle "+this.ClientHandle+" no longer on the radio after reconnect — re-detecting local GUI");
            if(this.GuiFixedID != "")
            {
                this.ClientHandle = "";
                this.SliceNumbs = [];
                this.Slice0 = {};
                this.Slice1 = {};
                this.pendingGuiResync = true;
            }
            else
            {
                this.clearActiveGuiBind();
                this.reevaluateGuiClients();
            }
        }, 6000);
    }

    disconnect()
    {
        this.disposed = true;
        if(this.reconnectTimer)
            clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        if(this.linkWatchdog)
            clearInterval(this.linkWatchdog);
        if(this.localGuiProbeTimer)
            clearInterval(this.localGuiProbeTimer);
        try { super.disconnect(); } catch(e) {}
    }

    // ---- Slice ownership ---------------------------------------------------------

    trackSliceOwner(status)
    {
        if(status === undefined || typeof status.topic !== "string" || !status.topic.startsWith("slice/") || status.payload === undefined)
            return;
        let n = parseInt(status.topic.split("/")[1]);
        if(isNaN(n))
            return;
        if(status.payload.client_handle !== undefined)
            this.sliceOwner[n] = this.normalizeHandle(status.payload.client_handle);
        else if(status.payload.in_use !== undefined && status.payload.in_use == 0)
            delete this.sliceOwner[n];
    }

    // Throttle reconnect chatter so config-only starts stay readable
    logReconnect(msg)
    {
        const now = Date.now();
        if(this.reconnectLogAt && (now - this.reconnectLogAt) < 30000)
        {
            log.debug(msg);
            return;
        }
        this.reconnectLogAt = now;
        if(this.everConnected)
            log.warn(msg);
        else
            log.warn(msg + " (no Flex yet — browser config editor still works)");
    }

    startDiscoveryListener()
    {
        try
        {
            const { discovery_listener } = require('flexradio-js/DiscoveryListener');
            const dl = discovery_listener();
            dl.on('discovery', (msg) => {
                if(msg === undefined || msg.payload === undefined)
                    return;
                // Only care about our configured radio
                if(msg.payload.ip !== undefined && this.IP !== undefined && String(msg.payload.ip) != String(this.IP))
                    return;
                this.ingestDiscoveryGuiClients(msg.payload);
            });
            log.debug("Flex discovery listening for local GUI clients (gui_client_ips)…");
        }
        catch(err)
        {
            log.warn("Flex discovery unavailable ("+err.message+") — using station/host fallback for local GUI");
        }
    }

    collectLocalIpv4s()
    {
        let ips = new Set();
        let ifaces = os.networkInterfaces();
        Object.keys(ifaces).forEach((name) => {
            (ifaces[name] || []).forEach((addr) => {
                let family = addr.family;
                if(family === "IPv4" || family === 4)
                {
                    if(!addr.internal)
                        ips.add(addr.address);
                }
            });
        });
        return ips;
    }

    splitDiscoveryList(value)
    {
        if(value === undefined || value === null || value === 0 || value === "0" || value === "")
            return [];
        if(Array.isArray(value))
            return value.map((v) => String(v).trim()).filter((v) => v !== "");
        return String(value).split(",").map((v) => v.trim()).filter((v) => v !== "");
    }

    normalizeHandle(handle)
    {
        if(handle === undefined || handle === null)
            return "";
        return String(handle).toLowerCase().replace(/^0x/, "");
    }

    ingestDiscoveryGuiClients(payload)
    {
        let ips = this.splitDiscoveryList(payload.gui_client_ips);
        let hosts = this.splitDiscoveryList(payload.gui_client_hosts);
        let programs = this.splitDiscoveryList(payload.gui_client_programs);
        let stations = this.splitDiscoveryList(payload.gui_client_stations);
        let handles = this.splitDiscoveryList(payload.gui_client_handles);
        let n = Math.max(handles.length, ips.length, programs.length);
        for(let i=0; i < n; i++)
        {
            let handle = handles[i];
            if(handle === undefined || handle == "")
                continue;
            this.discoveryByHandle[this.normalizeHandle(handle)] = {
                ip: ips[i],
                host: hosts[i],
                program: programs[i],
                station: stations[i]
            };
        }
    }

    isGuiProgram(program)
    {
        if(program === undefined || program == "")
            return false;
        let p = String(program).toLowerCase();
        return p.indexOf("aether") >= 0 || p.indexOf("smartsdr") >= 0;
    }

    isLocalIp(ip)
    {
        if(ip === undefined || ip == null || ip == "")
            return false;
        let s = String(ip).trim();
        if(this.localIpv4s.has(s))
            return true;
        for(let local of this.localIpv4s)
        {
            if(s.indexOf(local) >= 0)
                return true;
        }
        return false;
    }

    hostLooksLocal(host)
    {
        if(host === undefined || host == "")
            return false;
        let h = String(host).toLowerCase().split(".")[0];
        if(h == this.localHostname || h == String(this.computerName).toLowerCase())
            return true;
        return false;
    }

    stationLooksLocal(station)
    {
        if(station === undefined || station == "")
            return false;
        let s = String(station);
        let cn = this.computerName;
        if(cn == "")
            return false;
        let cnDel = cn.replace(String.fromCharCode(32), String.fromCharCode(127));
        if(s == cnDel || s == this.Station)
            return true;
        // Station often embeds PC name
        if(s.toLowerCase().indexOf(String(cn).toLowerCase()) >= 0)
            return true;
        if(s.toLowerCase().indexOf(this.localHostname) >= 0)
            return true;
        return false;
    }

    discoveryEntryForStatus(status)
    {
        if(status === undefined || status.topic === undefined || !status.topic.startsWith("client/"))
            return null;
        let handle = status.topic.split("/")[1];
        return this.discoveryByHandle[this.normalizeHandle(handle)] || null;
    }

    clientHandleOf(status)
    {
        if(status === undefined || typeof status.topic !== "string" || !status.topic.startsWith("client/"))
            return "";
        return this.normalizeHandle(status.topic.split("/")[1]);
    }

    rememberClientStatus(status)
    {
        let handle = this.clientHandleOf(status);
        if(handle == "" || status.payload === undefined || typeof status.payload !== "object")
            return status.payload;

        if(this.isClientDisconnected(status))
        {
            let last = Object.assign({}, this.clientInfoByHandle[handle] || {}, status.payload);
            delete this.clientInfoByHandle[handle];
            delete this.clientInfoLogged[handle];
            return last;
        }

        let merged = Object.assign({}, this.clientInfoByHandle[handle] || {}, status.payload);
        merged._handle = status.topic.split("/")[1];
        this.clientInfoByHandle[handle] = merged;

        let summary = "program="+(merged.program || "?")+" station="+(merged.station || "?")+" client_id="+(merged.client_id || "?");
        if(this.clientInfoLogged[handle] != summary)
        {
            this.clientInfoLogged[handle] = summary;
            log.info("Flex client 0x"+handle+": "+summary);
        }
        return merged;
    }

    isLocalGuiClient(status)
    {
        if(status === undefined || status.payload === undefined)
            return false;

        let handle = this.clientHandleOf(status);
        let payload = Object.assign({}, this.clientInfoByHandle[handle] || {}, status.payload);
        let disc = this.discoveryEntryForStatus(status);
        let program = payload.program || (disc ? disc.program : undefined);

        if(!this.isGuiProgram(program))
            return false;

        if(this.GuiProgram !== undefined && this.GuiProgram != "")
        {
            if(!this.programMatches(program, this.GuiProgram))
                return false;
        }

        // 1) Discovery IP on this machine (best MultiFlex filter)
        if(disc && this.isLocalIp(disc.ip))
            return true;
        // 2) Status payload IP if present
        if(payload.ip !== undefined && this.isLocalIp(payload.ip))
            return true;
        // 3) Hostname from discovery
        if(disc && this.hostLooksLocal(disc.host))
            return true;

        let stationLocal = this.stationLooksLocal(payload.station) || (disc && this.stationLooksLocal(disc.station));

        // 4) This program family runs here with a TCP session to the radio (station name irrelevant)
        if(this.localGuiFamilies !== null)
        {
            let family = this.programFamily(program);
            if(!this.localGuiFamilies.has(family))
                return false;
            let sameFamily = Object.keys(this.clientInfoByHandle).filter((h) =>
                this.programFamily(this.clientInfoByHandle[h].program) == family);
            if(sameFamily.length <= 1)
                return true;
            // Same program also on another MultiFlex PC: only the computer name in the station can tell them apart
            if(stationLocal)
                return true;
            let key = sameFamily.sort().join(",");
            if(this.ambiguousGuiWarned != key)
            {
                this.ambiguousGuiWarned = key;
                log.warn("Several "+program+" clients on the radio and none names this PC ("+this.computerName+") as station — set GuiClientID or enable FlexDiscovery");
            }
            return false;
        }

        // 5) No process info (not Windows): station contains this PC name
        return stationLocal;
    }

    programFamily(program)
    {
        if(program === undefined || program === null)
            return "";
        let p = String(program).toLowerCase();
        if(p.indexOf("aether") >= 0)
            return "aether";
        if(p.indexOf("smartsdr") >= 0)
            return "smartsdr";
        return "";
    }

    startLocalGuiProbe()
    {
        if(process.platform !== "win32")
            return;
        this.probeLocalGuiProcesses();
        let t = setInterval(() => this.probeLocalGuiProcesses(), 5000);
        if(t.unref)
            t.unref();
        this.localGuiProbeTimer = t;
    }

    probeLocalGuiProcesses()
    {
        if(this.localGuiProbeBusy)
            return;
        this.localGuiProbeBusy = true;
        const done = (families) => {
            this.localGuiProbeBusy = false;
            if(families === null)
                return;
            let before = this.localGuiFamilies === null ? null : [...this.localGuiFamilies].sort().join(",");
            this.localGuiFamilies = families;
            let now = [...families].sort().join(",");
            if(before !== now)
            {
                log.info("Local GUI on this PC: "+(now || "none")+" (TCP sessions to "+this.IP+":"+this.Port+")");
                this.reevaluateGuiClients();
            }
        };

        // netstat state column is localized (ESTABLISHED/HERGESTELLT) — match by remote address only
        cp.exec("netstat -ano -p TCP", { windowsHide: true }, (err, out) => {
            if(err)
                return done(null);
            let remote = String(this.IP)+":"+String(this.Port || 4992);
            let pids = new Set();
            String(out).split(/\r?\n/).forEach((line) => {
                let cols = line.trim().split(/\s+/);
                if(cols.length >= 5 && cols[0] == "TCP" && cols[2] == remote)
                {
                    let pid = Number(cols[cols.length - 1]);
                    if(pid > 0 && pid != process.pid)
                        pids.add(pid);
                }
            });
            if(pids.size == 0)
                return done(new Set());
            cp.exec("tasklist /FO CSV /NH", { windowsHide: true }, (err2, out2) => {
                if(err2)
                    return done(null);
                let families = new Set();
                String(out2).split(/\r?\n/).forEach((line) => {
                    let m = line.match(/^"([^"]*)","(\d+)"/);
                    if(m && pids.has(Number(m[2])))
                    {
                        let fam = this.programFamily(m[1]);
                        if(fam != "")
                            families.add(fam);
                    }
                });
                done(families);
            });
        });
    }

    reevaluateGuiClients()
    {
        if(this.GuiFixedID != "" || this.GuiClientID != "")
            return;
        Object.keys(this.clientInfoByHandle).forEach((h) => {
            let info = this.clientInfoByHandle[h];
            if(this.GuiClientID == "" && info._handle !== undefined)
                this.handleGuiClientStatus({ topic: "client/"+info._handle, payload: info });
        });
    }

    handleGuiClientStatus(status)
    {
        if(status === undefined || status.payload === undefined)
            return;

        let payload = this.rememberClientStatus(status);
        let id = payload.client_id;

        // Capture radio handle of the GUI we follow (needed for slice ownership / VFO etc.)
        if(id !== undefined && id != "" && this.GuiClientID != "" && id == this.GuiClientID)
            this.adoptGuiClientHandle(status);

        // Fixed override: never auto-switch, but handle above still applies
        if(this.GuiFixedID !== undefined && this.GuiFixedID != "")
            return;

        if(this.isClientDisconnected(status))
        {
            if(id !== undefined && id != "" && this.GuiClientID == id)
            {
                log.info("Local GUI offline ("+(this.ActiveGuiLabel || id)+") — waiting for SmartSDR/AetherSDR on this PC...");
                this.clearActiveGuiBind();
                this.reevaluateGuiClients();
            }
            return;
        }

        if(id === undefined || id == "")
            return;

        // Never follow remote MultiFlex GUIs
        if(!this.isLocalGuiClient(status))
            return;

        let known = this.matchKnownGuiClient(payload);
        let label = known ? known.label : (payload.program || "GUI");

        // Optional allow-list: if user configured specific IDs, only those (still local-only above)
        if(this.KnownGuiClients.length > 0 && !known)
        {
            // Still allow local auto if configured IDs are stale — match by program of known labels
            let prog = String(payload.program || "").toLowerCase();
            let labelHit = this.KnownGuiClients.find((k) => prog.indexOf(k.label.toLowerCase()) >= 0);
            if(!labelHit)
                return;
            label = labelHit.label;
        }

        if(this.GuiClientID != "" && this.GuiClientID != id)
        {
            if(this.GuiProgram !== undefined && this.GuiProgram != "")
            {
                if(this.programMatches(payload.program, this.GuiProgram))
                {
                    this.bindToGuiClient(id, label);
                    this.adoptGuiClientHandle(status);
                }
                return;
            }
            // Keep current local GUI until it disconnects
            return;
        }

        this.bindToGuiClient(id, label);
        this.adoptGuiClientHandle(status);
    }

    adoptGuiClientHandle(status)
    {
        if(status === undefined || status.topic === undefined)
            return;
        if(!status.topic.startsWith("client/"))
            return;

        let handle = status.topic.split("/")[1];
        if(handle === undefined || handle == "")
            return;

        if(status.payload !== undefined && status.payload.station !== undefined && status.payload.station != "")
            this.Station = status.payload.station;

        if(this.ClientHandle == handle)
            return;

        this.ClientHandle = handle;
        log.info("Using GUI client handle "+handle+" for slices ("+(this.ActiveGuiLabel || this.GuiClientID)+")");
        this.scheduleSliceResync();
    }

    // A slice status belongs to "our" GUI when the slice is owned by the GUI handle.
    // Status lines carry the handle of the client that CAUSED the change (S<handle>|...),
    // so a change made by VARAC/WSJT-X/SmartCAT arrives as S<other>|slice 0 RF_frequency=...
    // without client_handle. Ownership therefore comes from sliceOwner (last client_handle
    // seen for that slice), not from the sender.
    sliceBelongsToGui(status)
    {
        if(this.ClientHandle === undefined || this.ClientHandle == "")
            return false;
        let gui = this.normalizeHandle(this.ClientHandle);

        // Our own command echoes: state is already applied locally (avoid jog jitter)
        if(status.client !== undefined && this.client_handle
            && this.normalizeHandle(status.client) == this.normalizeHandle(this.client_handle))
            return false;

        if(status.payload !== undefined && status.payload.client_handle !== undefined)
            return this.normalizeHandle(status.payload.client_handle) == gui;

        let n = parseInt(String(status.topic).split("/")[1]);
        if(!isNaN(n))
        {
            if(this.sliceOwner[n] !== undefined)
                return this.sliceOwner[n] == gui;
            // closed slice (owner already dropped) that we still track
            if(status.payload !== undefined && status.payload.in_use == 0 && this.SliceNumbs.includes(n))
                return true;
        }

        if(status.client !== undefined && this.normalizeHandle(status.client) == gui)
            return true;
        return false;
    }

    applySliceStatus(status)
    {
        if(!this.sliceBelongsToGui(status))
            return;

        let reqSlice = status.topic.split("/");
        let svalue = parseInt(reqSlice[1]);
        if(isNaN(svalue))
            return;

        if(!this.SliceNumbs.includes(svalue) && this.SliceNumbs.length < 2)
            this.SliceNumbs.push(svalue);

        if(this.SliceNumbs.length > 0 && status.topic == "slice/"+this.SliceNumbs[0])
        {
            this.execSlice0(status.payload);
            if(status.payload.in_use !== undefined)
                this.handleActiveStateOfSlice(0);
        }
        else if(this.SliceNumbs.length > 1 && status.topic == "slice/"+this.SliceNumbs[1])
        {
            this.execSlice1(status.payload);
            if(status.payload.in_use !== undefined)
                this.handleActiveStateOfSlice(1);
        }

        if(this.pendingGuiResync && this.SliceNumbs.length > 0 && this.Slice0.RF_frequency !== undefined)
        {
            this.pendingGuiResync = false;
            log.info("Slices synced for GUI: "+this.SliceNumbs.join(",")+" freq="+this.Slice0.RF_frequency);
        }
    }

    scheduleSliceResync()
    {
        this.pendingGuiResync = true;
        this.SliceNumbs = [];
        this.Slice0 = {};
        this.Slice1 = {};
        this.fire("sub slice all");
        this.fire("sub pan all");
    }

    isClientDisconnected(status)
    {
        let p = status.payload;
        if(p === undefined)
            return false;
        if(p.disconnected !== undefined && (p.disconnected == 1 || p.disconnected === true || p.disconnected == "1"))
            return true;
        if(typeof p.status === "string" && p.status.toLowerCase().indexOf("disconnect") >= 0)
            return true;
        if(typeof status.topic === "string" && status.topic.toLowerCase().indexOf("disconnect") >= 0)
            return true;
        // Raw flex status often uses "connected" keyword; absence after a connect is handled by new statuses
        if(p.connected !== undefined && (p.connected == 0 || p.connected === false || p.connected == "0"))
            return true;
        return false;
    }

    matchKnownGuiClient(payload)
    {
        if(payload === undefined || payload.client_id === undefined)
            return null;

        for(let i=0; i < this.KnownGuiClients.length; i++)
        {
            if(this.KnownGuiClients[i].id == payload.client_id)
                return this.KnownGuiClients[i];
        }

        // Also match by program name if IDs differ after GUI reinstall but GuiProgram / labels help
        if(payload.program !== undefined)
        {
            let prog = String(payload.program).toLowerCase();
            for(let i=0; i < this.KnownGuiClients.length; i++)
            {
                let label = this.KnownGuiClients[i].label.toLowerCase();
                if(prog.indexOf(label) >= 0 || (label == "smartsdr" && prog.indexOf("smartsdr") >= 0))
                {
                    // Prefer configured GUI programs even if StationName != GUI station
                    return { id: payload.client_id, label: this.KnownGuiClients[i].label };
                }
            }
        }
        return null;
    }

    programMatches(program, wanted)
    {
        if(program === undefined || wanted === undefined || wanted == "")
            return false;
        return String(program).toLowerCase().indexOf(String(wanted).toLowerCase()) >= 0;
    }

    bindToGuiClient(clientId, label)
    {
        if(clientId === undefined || clientId == "")
            return;
        if(this.GuiClientID == clientId)
            return;

        this.GuiClientID = clientId;
        this.SmartSDRClientID = clientId;
        this.ActiveGuiLabel = label || "";
        this.fire("client bind client_id="+clientId);
        log.info("Following GUI client"+(label ? (" ("+label+")") : "")+" with id "+clientId);
        // Slice ownership follows the GUI handle (adoptGuiClientHandle); force refresh
        this.scheduleSliceResync();
    }

    clearActiveGuiBind()
    {
        this.GuiClientID = "";
        this.SmartSDRClientID = "";
        this.ActiveGuiLabel = "";
        this.ClientHandle = "";
        this.SliceNumbs = [];
        this.Slice0 = {};
        this.Slice1 = {};
        this.pendingGuiResync = false;
    }

    matchesGuiClientDiscovery(payload)
    {
        if(this.GuiClientID !== undefined && this.GuiClientID != "")
            return false;
        if(payload === undefined || payload.station === undefined || payload.client_id === undefined)
            return false;
        if(payload.station != this.Station)
            return false;
        if(this.GuiProgram !== undefined && this.GuiProgram != "")
        {
            if(payload.program === undefined)
                return true;
            if(!this.programMatches(payload.program, this.GuiProgram))
                return false;
        }
        return true;
    }

    handleActiveStateOfSlice(ab)
    {
        if(ab==0)
        {
            if(this.Slice0.in_use==0)
            {
                this.SliceNumbs.splice(0, 1);
                Object.assign(this.Slice0, this.Slice1);
            }
            return;
        }

        if(ab==1)
        {
            if(this.Slice1.in_use==0)
            {
                this.SliceNumbs.splice(1, 1);
                Object.assign(this.Slice1, this.Slice0);
            }
            return;
        }
    }

    startInitTimeout() {
        return setTimeout(() => {
            log.debug('Filling init data.. Hold on...');
            this.execInitMsg();
        }, 3000);
    }

    execSlice0(payload)
    {
        let dd = this.fire("slice list");

        this.Slice0 = { ...this.Slice0, ...payload};

        if(this.Slice0.mode != "CW")
        {
            if(this.Filter.indexOf(this.Slice0.filter_hi-this.Slice0.filter_lo) > -1)
            {
                this.Slice0.InitFilterBW = this.Slice0.filter_hi-this.Slice0.filter_lo;
            }
        }
        else
        {
            if(this.CWFilter.indexOf(this.Slice0.filter_hi-this.Slice0.filter_lo) > -1)
            {
                this.Slice0.InitFilterBW = this.Slice0.filter_hi-this.Slice0.filter_lo;
            }
        }
    }

    execSlice1(payload)
    {
        this.Slice1 = { ...this.Slice1, ...payload};

        if(this.Slice1.mode != "CW")
        {
            if(this.Filter.indexOf(this.Slice1.filter_hi-this.Slice1.filter_lo) > -1)
            {
                this.Slice1.InitFilterBW = this.Slice1.filter_hi-this.Slice1.filter_lo;
            }
        }
        else
        {
            if(this.CWFilter.indexOf(this.Slice1.filter_hi-this.Slice1.filter_lo) > -1)
            {
                this.Slice1.InitFilterBW = this.Slice1.filter_hi-this.Slice1.filter_lo;
            }
        }
    }

    fire(cmd)
    {
        if(cmd == null || cmd.includes("undefined") || cmd.includes("NaN"))
           return;

        // Offline: writing to a destroyed socket throws/emits errors — drop quietly,
        // the reconnect restores subscriptions and the bind.
        let state = this.getConnectionState();
        if(state === 'disconnected' || !this.connection || this.connection.destroyed)
        {
            this.droppedWhileOffline++;
            log.debug("Flex offline — dropped: "+cmd);
            return;
        }

        this.lastSentCmd = cmd;
        this.send(cmd, function(res) {
            //console.log('recevied response: ' + JSON.stringify(response));
        });
    }

    getSliceList()
    {
        this.send("slice list", (res) => {
            this.MasterEmitter.emit("responseList", res);
            //console.log('recevied response: ' + JSON.stringify(response));
        });        
    }

    execInitMsg()
    {
        if((this.ClientHandle == "" || !this.IsInit))
        {
            if(this.ClientHandle == "")
            {
                // Prefer local SmartSDR/AetherSDR (same PC), then bound id, then station name
                let determineClientHandle = this.initTemp.filter((elm) =>
                    elm.topic !== undefined && elm.topic.startsWith("client/")
                    && elm.payload !== undefined && this.isLocalGuiClient(elm));

                if(determineClientHandle.length == 0)
                {
                    determineClientHandle = this.initTemp.filter((elm) => {
                        if(elm.topic === undefined || !elm.topic.startsWith("client/") || elm.payload === undefined)
                            return false;
                        if(this.GuiClientID != "" && elm.payload.client_id == this.GuiClientID)
                            return true;
                        return false;
                    });
                }

                if(determineClientHandle.length == 0)
                {
                    determineClientHandle = this.initTemp.filter((elm) =>
                        elm.topic !== undefined && elm.topic.startsWith("client/")
                        && elm.payload !== undefined && elm.payload.station == this.Station
                        && this.isGuiProgram(elm.payload.program));
                }

                if(determineClientHandle.length>0)
                {
                    let cvalarr = determineClientHandle[0].topic.split("/");
                    this.ClientHandle = cvalarr[1];
                    if(determineClientHandle[0].payload.client_id !== undefined && this.GuiClientID == "")
                    {
                        let p = determineClientHandle[0].payload;
                        let known = this.matchKnownGuiClient(p);
                        this.bindToGuiClient(p.client_id, known ? known.label : (p.program || "GUI"));
                    }
                    if(determineClientHandle[0].payload.station !== undefined)
                        this.Station = determineClientHandle[0].payload.station;
                }
            }

            if(this.HerculesHandle == undefined || this.HerculesHandle == "")
            {
                if(this.initTemp.length > 0)
                    this.HerculesHandle = this.initTemp[0].client;
            }
            

            let dot = this.initTemp.filter((elm) =>
                elm.payload !== undefined
                && elm.payload.client_handle == this.ClientHandle
                && elm.topic !== undefined
                && elm.topic.startsWith("slice"));
            if(dot.length>1)
                dot.sort((a, b) => a.payload.RF_frequency - b.payload.RF_frequency);

            let cnt =0;

            dot.forEach(element => {

                if(element.type=="status" && element.topic.startsWith("slice/"))
                {
                    let svalue = parseInt(element.topic.split("/")[1]);

                    if(!this.SliceNumbs.includes(svalue) && this.SliceNumbs.length<2)
                    {
                        this.SliceNumbs.push(svalue);
                        this["execSlice"+cnt](element.payload);
                        cnt++;
                    }                                        
                }
            });
            this.IsInit = true;
            this.initTemp = [];
            if(this.ClientHandle == "" || this.SliceNumbs.length == 0)
            {
                log.info("Initialize: no GUI slices yet (ClientHandle="+this.ClientHandle+"). Waiting for AetherSDR/SmartSDR client status…");
                this.pendingGuiResync = true;
            }
            else
            {
                log.info("Initialize successful. GUI handle="+this.ClientHandle+" slices="+this.SliceNumbs.join(",")+". Have fun!");
            }
        }
    }
}

module.exports = xxFlexRadio; 