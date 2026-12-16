// hercules.log rotation keeps at most 5 files; the oldest is deleted
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { rotateLogs, MAX_LOG_FILES } = require("../consolebridge.js");

test("rotation keeps hercules.log + 4 backups and deletes the oldest", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hlog-"));
    const file = path.join(dir, "hercules.log");
    try
    {
        for(let n = 1; n <= 7; n++)
        {
            fs.writeFileSync(file, "gen" + n);
            rotateLogs(file);
        }
        fs.writeFileSync(file, "gen8");
        const files = fs.readdirSync(dir).sort();
        assert.strictEqual(MAX_LOG_FILES, 5);
        assert.deepStrictEqual(files, ["hercules.log", "hercules.log.1", "hercules.log.2", "hercules.log.3", "hercules.log.4"]);
        assert.strictEqual(fs.readFileSync(file + ".1", "utf8"), "gen7");
        assert.strictEqual(fs.readFileSync(file + ".4", "utf8"), "gen4", "gen1..gen3 deleted");
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
