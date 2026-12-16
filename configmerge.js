/**
 * Import an old config JSON into the current one (config editor "Import…").
 *
 * Rules:
 * - only keys that exist in the CURRENT file are filled (keys that no longer exist are ignored)
 * - keys missing in the old file keep their current value
 * - nested objects are merged key by key with the same rules (report paths: "Parent.Child");
 *   an empty object {} in the current file has no schema and takes the old object as a whole
 * - the value type comes from the current file; convertible values are converted
 *   ("4992" -> 4992, "true" -> true, "a,b" -> ["a","b"]), others are rejected (current value kept)
 *
 * Both functions are self-contained: configeditor.js embeds their source in the browser page.
 */

function coerceImportValue(current, value)
{
    const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
    if(current === null || current === undefined)
        return { ok: true, value, fixed: false };

    if(typeof current === "number")
    {
        if(typeof value === "number" && Number.isFinite(value))
            return { ok: true, value, fixed: false };
        if(typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)))
            return { ok: true, value: Number(value), fixed: true };
        return { ok: false };
    }
    if(typeof current === "boolean")
    {
        if(typeof value === "boolean")
            return { ok: true, value, fixed: false };
        const s = String(value).trim().toLowerCase();
        if(s === "true" || s === "1")
            return { ok: true, value: true, fixed: true };
        if(s === "false" || s === "0")
            return { ok: true, value: false, fixed: true };
        return { ok: false };
    }
    if(Array.isArray(current))
    {
        let arr = null;
        let fixed = false;
        if(Array.isArray(value))
            arr = value.slice();
        else if(typeof value === "string")
        {
            arr = value.split(",").map((x) => x.trim()).filter((x) => x !== "");
            fixed = true;
        }
        else
            return { ok: false };
        const numeric = current.length > 0 && current.every((x) => typeof x === "number");
        if(numeric)
        {
            const nums = arr.map((x) => (typeof x === "number" ? x : Number(String(x).trim())));
            if(nums.some((n) => !Number.isFinite(n)))
                return { ok: false };
            if(arr.some((x) => typeof x !== "number"))
                fixed = true;
            arr = nums;
        }
        return { ok: true, value: arr, fixed };
    }
    if(isObj(current))
        return isObj(value) ? { ok: true, value, fixed: false } : { ok: false };
    // string
    if(typeof value === "string")
        return { ok: true, value, fixed: false };
    if(typeof value === "number" || typeof value === "boolean")
        return { ok: true, value: String(value), fixed: true };
    return { ok: false };
}

function mergeImportedIntoCurrent(current, imported)
{
    const report = { taken: [], converted: [], kept: [], ignored: [], rejected: [] };
    const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
    const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    // Nested objects are merged key by key with the same rules; report keys use dotted paths
    const walk = (cur, imp, prefix) => {
        const out = Object.assign({}, cur);
        Object.keys(out).forEach((key) => {
            const path = prefix + key;
            if(!has(imp, key))
            {
                report.kept.push(path);
                return;
            }
            if(isObj(out[key]) && Object.keys(out[key]).length > 0)
            {
                if(isObj(imp[key]))
                    out[key] = walk(out[key], imp[key], path + ".");
                else
                    report.rejected.push(path);
                return;
            }
            const r = coerceImportValue(out[key], imp[key]);
            if(!r.ok)
            {
                report.rejected.push(path);
                return;
            }
            out[key] = r.value;
            report.taken.push(path);
            if(r.fixed)
                report.converted.push(path);
        });
        Object.keys(imp).forEach((key) => {
            if(!has(out, key))
                report.ignored.push(prefix + key);
        });
        return out;
    };
    if(!isObj(imported))
        return { data: Object.assign({}, current), report };
    return { data: walk(current, imported, ""), report };
}

module.exports = { coerceImportValue, mergeImportedIntoCurrent };
