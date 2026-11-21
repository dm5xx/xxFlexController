/**
 * Update OverlayText in public/global.json.
 * - Build id: yyyymmddxx (e.g. Build 2026102501) — same day → xx+1; new day → today+01
 * - Product Version (e.g. Version 1.5): only when explicitly passed
 */
const fs = require("fs");
const path = require("path");

const GLOBAL_PATH = path.join(__dirname, "..", "public", "global.json");
/** Prefer "Build 2026102501"; fallback: any 10-digit 20yymmddxx */
const BUILD_RE = /\bBuild\s+(\d{10})\b/i;
const BARE_RE = /\b(20\d{8})\b/;
const VERSION_RE = /\bVersion\s+(\d+(?:\.\d+)*)\b/i;

function todayYyyymmdd(d)
{
    const dt = d || new Date();
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, "0");
    const day = String(dt.getDate()).padStart(2, "0");
    return String(y) + m + day;
}

function nextBuildId(existingId, now)
{
    const today = todayYyyymmdd(now);
    if(!existingId || !/^\d{10}$/.test(String(existingId)))
        return today + "01";

    const id = String(existingId);
    const datePart = id.slice(0, 8);
    const seqPart = parseInt(id.slice(8, 10), 10);

    if(datePart === today)
    {
        const next = (Number.isFinite(seqPart) ? seqPart : 0) + 1;
        if(next > 99)
            throw new Error("Build sequence xx exceeds 99 for " + today);
        return today + String(next).padStart(2, "0");
    }
    return today + "01";
}

function findBuildId(overlayText)
{
    const text = typeof overlayText === "string" ? overlayText : "";
    let m = text.match(BUILD_RE);
    if(m)
        return { id: m[1], index: m.index, length: m[0].length, hasBuildPrefix: true, full: m[0] };
    m = text.match(BARE_RE);
    if(m)
        return { id: m[1], index: m.index, length: m[0].length, hasBuildPrefix: false, full: m[0] };
    return null;
}

function applyBump(overlayText, now)
{
    const text = typeof overlayText === "string" ? overlayText : "";
    const found = findBuildId(text);
    const newId = nextBuildId(found ? found.id : null, now);

    if(found)
    {
        const replacement = found.hasBuildPrefix
            ? found.full.replace(found.id, newId)
            : newId;
        const next = text.slice(0, found.index) + replacement + text.slice(found.index + found.length);
        return { text: next, oldId: found.id, newId };
    }

    const sep = text.length && !/\s$/.test(text) ? " " : "";
    return {
        text: text + sep + "Build " + newId,
        oldId: null,
        newId
    };
}

function normalizeProductVersion(ver)
{
    if(ver == null)
        return null;
    const s = String(ver).trim();
    if(!s)
        return null;
    if(!/^\d+(?:\.\d+)*$/.test(s))
        throw new Error("Invalid product version (use e.g. 1.5 or 1.6.0): " + s);
    return s;
}

function applyProductVersion(overlayText, version)
{
    const ver = normalizeProductVersion(version);
    if(!ver)
        return { text: typeof overlayText === "string" ? overlayText : "", oldVersion: null, newVersion: null };

    const text = typeof overlayText === "string" ? overlayText : "";
    const m = text.match(VERSION_RE);
    if(m)
    {
        const next = text.slice(0, m.index) + "Version " + ver + text.slice(m.index + m[0].length);
        return { text: next, oldVersion: m[1], newVersion: ver };
    }

    // Insert before "Build …" when present, else append
    const build = text.match(BUILD_RE);
    if(build)
    {
        const before = text.slice(0, build.index).replace(/\s+$/, "");
        const after = text.slice(build.index);
        const sep = before.length ? " " : "";
        return {
            text: before + sep + "Version " + ver + " " + after,
            oldVersion: null,
            newVersion: ver
        };
    }

    const sep = text.length && !/\s$/.test(text) ? " " : "";
    return {
        text: text + sep + "Version " + ver,
        oldVersion: null,
        newVersion: ver
    };
}

function bumpOverlayBuild(options)
{
    const opts = options || {};
    const filePath = opts.filePath || GLOBAL_PATH;
    const now = opts.now || new Date();
    const dryRun = opts.dryRun === true;
    const doBuildBump = opts.bumpBuild !== false;
    const productVersion = opts.productVersion != null
        ? opts.productVersion
        : (opts.version != null ? opts.version : null);

    if(!fs.existsSync(filePath))
        throw new Error("Missing " + filePath);

    const raw = fs.readFileSync(filePath, "utf8");
    const data = JSON.parse(raw);
    if(typeof data.OverlayText !== "string")
        data.OverlayText = "";

    let text = data.OverlayText;
    let oldId = null;
    let newId = null;
    let oldVersion = null;
    let newVersion = null;

    if(doBuildBump)
    {
        const result = applyBump(text, now);
        text = result.text;
        oldId = result.oldId;
        newId = result.newId;
    }

    if(productVersion != null && String(productVersion).trim() !== "")
    {
        const vr = applyProductVersion(text, productVersion);
        text = vr.text;
        oldVersion = vr.oldVersion;
        newVersion = vr.newVersion;
    }

    data.OverlayText = text;

    if(!dryRun)
        fs.writeFileSync(filePath, JSON.stringify(data, null, 4) + "\n", "utf8");

    return {
        filePath,
        oldId,
        newId,
        oldVersion,
        newVersion,
        overlayText: text
    };
}

if(require.main === module)
{
    try
    {
        const argv = process.argv.slice(2);
        let productVersion = null;
        let bumpBuild = true;
        for(let i = 0; i < argv.length; i++)
        {
            const a = argv[i];
            if(a === "--no-bump")
                bumpBuild = false;
            else if(a.startsWith("--version="))
                productVersion = a.slice("--version=".length);
            else if(a.startsWith("--set-version="))
                productVersion = a.slice("--set-version=".length);
            else if((a === "--version" || a === "--set-version") && argv[i + 1])
            {
                productVersion = argv[i + 1];
                i++;
            }
        }
        const r = bumpOverlayBuild({ bumpBuild, productVersion });
        if(r.newId)
            console.log("Overlay build: " + (r.oldId || "(none)") + " → " + r.newId);
        if(r.newVersion)
            console.log("Overlay version: " + (r.oldVersion || "(none)") + " → " + r.newVersion);
        console.log("OverlayText: " + r.overlayText);
    }
    catch(err)
    {
        console.error(err.message || err);
        process.exit(1);
    }
}

module.exports = {
    todayYyyymmdd,
    nextBuildId,
    findBuildId,
    applyBump,
    applyProductVersion,
    normalizeProductVersion,
    bumpOverlayBuild,
    GLOBAL_PATH
};
