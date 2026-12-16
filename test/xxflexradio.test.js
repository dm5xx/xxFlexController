// Connection supervision + slice ownership against a fake radio on a real TCP socket.
const test = require("node:test");
const assert = require("node:assert");
const net = require("node:net");
const { EventEmitter } = require("node:events");
const xxFlexRadio = require("../xxflexradio.js");

const defaults = {
    CWFilter: [50, 100, 250, 400, 500, 800, 1000, 3000],
    Filter: [1200, 1800, 2100, 2400, 2700, 2900, 3300, 4000, 6000],
    PanBW: [0.005, 0.010, 0.050, 0.100, 0.250]
};

// Minimal SmartSDR radio: V/H greeting, R<seq>|0| for every command, records commands per connection
function startFakeRadio()
{
    const conns = [];
    const server = net.createServer((sock) => {
        const conn = { sock, cmds: [] };
        conns.push(conn);
        sock.write("V1.4.0.0\nH0000ABCD\n");
        let buf = "";
        sock.on("data", (d) => {
            buf += d.toString("utf8");
            let i;
            while((i = buf.indexOf("\n")) >= 0)
            {
                const line = buf.slice(0, i).replace(/\r$/, "");
                buf = buf.slice(i + 1);
                const m = line.match(/^C(\d+)\|(.*)$/);
                if(m)
                {
                    conn.cmds.push(m[2]);
                    try { sock.write("R" + m[1] + "|0|\n"); } catch(e) {}
                }
            }
        });
        sock.on("error", () => {});
    });
    return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, conns, port: server.address().port })));
}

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

function makeRadio(port)
{
    const em = new EventEmitter();
    const events = [];
    em.on("connected", () => events.push("connected"));
    em.on("error", () => events.push("error"));
    const r = new xxFlexRadio({ FlexIP: "127.0.0.1", FlexPort: port }, defaults, em);
    return { r, events };
}

test("slice changes from another client (VARAC/CAT) update the cached VFO", async () => {
    const fake = await startFakeRadio();
    const { r } = makeRadio(fake.port);
    try
    {
        await waitFor(() => r.getConnectionState() === "connected", 5000, "connect");
        // State as after init: GUI 0x11111111 owns slice 0 on 20 m
        r.IsInit = true;
        r.ClientHandle = "0x11111111";
        r.SliceNumbs = [0];
        r.Slice0 = { RF_frequency: 14.074, mode: "DIGU", step: 100 };
        const sock = fake.conns[0].sock;
        sock.write("S0|slice 0 in_use=1 client_handle=0x11111111 RF_frequency=14.074 mode=DIGU\n");
        // VARAC switches band: status comes with VARAC's handle and no client_handle
        sock.write("S22222222|slice 0 RF_frequency=7.074\n");
        await waitFor(() => r.Slice0.RF_frequency === 7.074, 2000, "slice update from other client");

        // Our own echo is ignored (local state already applied while spinning the jog)
        sock.write("S0000ABCD|slice 0 RF_frequency=3.5\n");
        // A slice owned by someone else is ignored
        sock.write("S0|slice 1 in_use=1 client_handle=0x33333333 RF_frequency=21.0\n");
        await new Promise((res) => setTimeout(res, 200));
        assert.strictEqual(r.Slice0.RF_frequency, 7.074);
        assert.deepStrictEqual(r.SliceNumbs, [0]);
    }
    finally
    {
        r.disconnect();
        fake.server.close();
    }
});

test("radio closes the connection: Hercules reconnects and restores subscriptions + bind", async () => {
    const fake = await startFakeRadio();
    const { r, events } = makeRadio(fake.port);
    try
    {
        await waitFor(() => r.getConnectionState() === "connected", 5000, "connect");
        r.IsInit = true;
        r.GuiClientID = "GUI-ID-1";
        r.ClientHandle = "0x11111111";
        r.SliceNumbs = [0];
        r.Slice0 = { RF_frequency: 14.074, mode: "USB" };

        // Clean close by the radio (FIN) — flexradio-js emits 'disconnected', not 'close'
        fake.conns[0].sock.end();
        await waitFor(() => fake.conns.length >= 2, 5000, "reconnect");
        await waitFor(() => r.getConnectionState() === "connected", 5000, "connected again");
        const cmds = fake.conns[1].cmds;
        await waitFor(() => cmds.includes("client bind client_id=GUI-ID-1"), 2000, "rebind");
        for(const c of ["sub client all", "sub slice all", "sub pan all", "sub radio all"])
            assert.ok(cmds.includes(c), "missing " + c);
        // Slice state kept: controller keeps working right away
        assert.strictEqual(r.Slice0.RF_frequency, 14.074);
        assert.deepStrictEqual(r.SliceNumbs, [0]);
        assert.deepStrictEqual(events.filter((e) => e === "connected").length, 2);
        assert.ok(events.includes("error"), "LED red on loss");
    }
    finally
    {
        r.disconnect();
        fake.server.close();
    }
});

test("commands while offline are dropped without throwing; disconnect() stops reconnects", async () => {
    const fake = await startFakeRadio();
    const { r } = makeRadio(fake.port);
    try
    {
        await waitFor(() => r.getConnectionState() === "connected", 5000, "connect");
        r.disconnect();
        await waitFor(() => r.getConnectionState() === "disconnected", 2000, "disconnected");
        assert.doesNotThrow(() => r.fire("slice tune 0 14.1"));
        await new Promise((res) => setTimeout(res, 1500));
        assert.strictEqual(fake.conns.length, 1, "no reconnect after disconnect()");
    }
    finally
    {
        fake.server.close();
    }
});
