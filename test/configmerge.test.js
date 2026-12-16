// Import of old config JSON into the current file (config editor "Import…")
const test = require("node:test");
const assert = require("node:assert");
const { mergeImportedIntoCurrent } = require("../configmerge.js");

const current = {
    FlexIP: "192.168.1.10",
    FlexPort: 4992,
    FlexDiscovery: false,
    JogCoolDown: 100,
    MidimapFile: "hercules.xlsx",
    PanBW: [0.005, 0.01],
    CWMakro: ["DM5XX", "tu"]
};

test("only existing fields are filled, missing ones stay, removed ones are not created", () => {
    const old = { FlexIP: "10.0.0.5", StationName: "OLDPC", SmartSDRClientID: "abc" };
    const { data, report } = mergeImportedIntoCurrent(current, old);
    assert.strictEqual(data.FlexIP, "10.0.0.5");
    assert.strictEqual(data.FlexPort, 4992);
    assert.strictEqual(data.JogCoolDown, 100);
    assert.ok(!("StationName" in data));
    assert.ok(!("SmartSDRClientID" in data));
    assert.deepStrictEqual(Object.keys(data), Object.keys(current));
    assert.deepStrictEqual(report.taken, ["FlexIP"]);
    assert.deepStrictEqual(report.ignored.sort(), ["SmartSDRClientID", "StationName"]);
    assert.ok(report.kept.includes("FlexPort"));
    assert.strictEqual(current.FlexIP, "192.168.1.10", "input not mutated");
});

test("types follow the current file; convertible values are converted, others rejected", () => {
    const old = {
        FlexPort: "4993",
        FlexDiscovery: "true",
        JogCoolDown: "fast",
        PanBW: "0.005, 0.05",
        CWMakro: "DL1ABC, 73",
        MidimapFile: 5
    };
    const { data, report } = mergeImportedIntoCurrent(current, old);
    assert.strictEqual(data.FlexPort, 4993);
    assert.strictEqual(data.FlexDiscovery, true);
    assert.strictEqual(data.JogCoolDown, 100, "unconvertible keeps current");
    assert.deepStrictEqual(data.PanBW, [0.005, 0.05]);
    assert.deepStrictEqual(data.CWMakro, ["DL1ABC", "73"]);
    assert.strictEqual(data.MidimapFile, "5");
    assert.deepStrictEqual(report.rejected, ["JogCoolDown"]);
    assert.ok(report.converted.includes("FlexPort"));
});

test("arrays and same-typed values are taken as-is; bad roots change nothing", () => {
    const { data } = mergeImportedIntoCurrent(current, { PanBW: [0.1, 0.25, 0.5], CWMakro: [] });
    assert.deepStrictEqual(data.PanBW, [0.1, 0.25, 0.5]);
    assert.deepStrictEqual(data.CWMakro, []);
    assert.deepStrictEqual(mergeImportedIntoCurrent(current, [1, 2]).data, current);
    assert.deepStrictEqual(mergeImportedIntoCurrent(current, null).data, current);
    assert.deepStrictEqual(mergeImportedIntoCurrent(current, { PanBW: [0.1, "x"] }).data.PanBW, current.PanBW);
});

test("nested objects are merged key by key with the same rules", () => {
    const cur = {
        FlexIP: "1.2.3.4",
        Filter: { USB: [100, 2800], CW: [400, 800], NewMode: [0, 3000] },
        Free: {}
    };
    const old = {
        Filter: { USB: "200, 3000", CW: "x", Gone: [1, 2] },
        Free: { A: 1 }
    };
    const { data, report } = mergeImportedIntoCurrent(cur, old);
    assert.deepStrictEqual(data.Filter, { USB: [200, 3000], CW: [400, 800], NewMode: [0, 3000] });
    assert.deepStrictEqual(data.Free, { A: 1 }, "empty object has no schema: taken whole");
    assert.deepStrictEqual(report.taken, ["Filter.USB", "Free"]);
    assert.deepStrictEqual(report.converted, ["Filter.USB"]);
    assert.deepStrictEqual(report.rejected, ["Filter.CW"]);
    assert.deepStrictEqual(report.ignored, ["Filter.Gone"]);
    assert.deepStrictEqual(report.kept, ["FlexIP", "Filter.NewMode"]);
    assert.deepStrictEqual(cur.Filter.USB, [100, 2800], "input not mutated");
    const bad = mergeImportedIntoCurrent(cur, { Filter: "nope" });
    assert.deepStrictEqual(bad.data.Filter, cur.Filter);
    assert.deepStrictEqual(bad.report.rejected, ["Filter"]);
});

test("editor page embeds the merge code and its script parses", async () => {
    const editor = require("../configeditor.js");
    const srv = editor.start({ port: 0, openBrowser: false, fatal: false });
    await new Promise((r) => srv.on("listening", r));
    try
    {
        const html = await (await fetch("http://127.0.0.1:" + srv.address().port + "/")).text();
        const script = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));
        assert.ok(script.includes("function mergeImportedIntoCurrent(current, imported)"));
        assert.ok(script.includes("function coerceImportValue(current, value)"));
        assert.ok(html.includes('id="importDlg"') && script.includes("function askImportTarget(fileName)"));
        assert.doesNotThrow(() => new Function(script));
    }
    finally
    {
        srv.close();
    }
});
