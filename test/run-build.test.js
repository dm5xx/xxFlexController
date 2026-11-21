const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
    wantsUpversion,
    wantsNoBump,
    shouldBumpBuild,
    parseProductVersion,
    runBuild
} = require("../scripts/run-build.js");
const { bumpOverlayBuild } = require("../scripts/bump-overlay-build.js");

describe("run-build OverlayText build bump", () =>
{
    it("wantsUpversion still detects --upversion (compat)", () =>
    {
        assert.equal(wantsUpversion(["--upversion"], {}), true);
        assert.equal(wantsUpversion(["--version"], {}), false);
        assert.equal(wantsUpversion([], {}), false);
    });

    it("shouldBumpBuild is true by default", () =>
    {
        assert.equal(shouldBumpBuild([], {}), true);
        assert.equal(shouldBumpBuild(["--upversion"], {}), true);
    });

    it("shouldBumpBuild is false with --no-bump", () =>
    {
        assert.equal(wantsNoBump(["--no-bump"], {}), true);
        assert.equal(shouldBumpBuild(["--no-bump"], {}), false);
        assert.equal(shouldBumpBuild([], { npm_config_no_bump: "" }), false);
    });

    it("parseProductVersion reads --version= and --version next arg", () =>
    {
        assert.equal(parseProductVersion(["--version=1.6"], {}), "1.6");
        assert.equal(parseProductVersion(["--version", "1.6.0"], {}), "1.6.0");
        assert.equal(parseProductVersion(["--set-version=2.0"], {}), "2.0");
        assert.equal(parseProductVersion([], { HERCULES_VERSION: "1.7" }), "1.7");
        assert.equal(parseProductVersion([], {}), null);
    });

    it("runBuild bumps by default when skipExe", () =>
    {
        let bumped = false;
        let seenOpts = null;
        const r = runBuild([], {
            skipExe: true,
            env: {},
            bumpFn: (o) =>
            {
                bumped = true;
                seenOpts = o;
                return { oldId: "2026102501", newId: "2026102502" };
            },
            log: () => {}
        });
        assert.equal(bumped, true);
        assert.equal(seenOpts.bumpBuild, true);
        assert.equal(r.bumped, true);
        assert.equal(r.status, 0);
    });

    it("runBuild with --no-bump does not bump", () =>
    {
        let called = false;
        const r = runBuild(["--no-bump"], {
            skipExe: true,
            env: {},
            bumpFn: (o) =>
            {
                called = true;
                return { oldId: null, newId: null, bumpBuild: o.bumpBuild };
            },
            log: () => {}
        });
        assert.equal(called, false);
        assert.equal(r.bumped, false);
    });

    it("runBuild with --version sets product version and bumps build", () =>
    {
        let seenOpts = null;
        const r = runBuild(["--version=1.6"], {
            skipExe: true,
            env: {},
            bumpFn: (o) =>
            {
                seenOpts = o;
                return {
                    oldId: "2026102501",
                    newId: "2026102502",
                    oldVersion: "1.5",
                    newVersion: "1.6"
                };
            },
            log: () => {}
        });
        assert.equal(seenOpts.bumpBuild, true);
        assert.equal(seenOpts.productVersion, "1.6");
        assert.equal(r.productVersion, "1.6");
        assert.equal(r.bumped, true);
    });

    it("runBuild --no-bump --version still writes version", () =>
    {
        let seenOpts = null;
        runBuild(["--no-bump", "--version=1.6"], {
            skipExe: true,
            env: {},
            bumpFn: (o) =>
            {
                seenOpts = o;
                return { oldVersion: "1.5", newVersion: "1.6" };
            },
            log: () => {}
        });
        assert.equal(seenOpts.bumpBuild, false);
        assert.equal(seenOpts.productVersion, "1.6");
    });

    it("bumpOverlayBuild writes new Build id into OverlayText JSON", () =>
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hercules-bump-"));
        const file = path.join(dir, "global.json");
        fs.writeFileSync(file, JSON.stringify({
            OverlayText: "Hercules Version 1.5 Build 2026102501",
            OverlayTime: 2
        }, null, 4));
        const r = bumpOverlayBuild({
            filePath: file,
            now: new Date(2026, 9, 25),
            productVersion: "1.6"
        });
        const saved = JSON.parse(fs.readFileSync(file, "utf8"));
        assert.equal(r.newId, "2026102502");
        assert.equal(r.newVersion, "1.6");
        assert.match(saved.OverlayText, /Build 2026102502/);
        assert.match(saved.OverlayText, /Version 1\.6/);
        fs.rmSync(dir, { recursive: true, force: true });
    });
});
