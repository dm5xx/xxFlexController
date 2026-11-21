/**
 * npm run build                         → bump OverlayText Build yyyymmddxx, EXE + rh.zip + root EXE
 * npm run build -- --version=1.6        → same + set product Version in OverlayText
 * npm run build -- --version 1.6        → same
 * npm run build -- --set-version=1.6    → same (alias)
 * npm run build -- --no-bump            → package only (optional --version still applied)
 * npm run build:upversion               → alias of build
 *
 * Product Version is never auto-incremented — only when --version / --set-version is given.
 */
const { spawnSync } = require("child_process");
const path = require("path");

const root = path.join(__dirname, "..");

function envFlag(env, name)
{
    const e = env || process.env;
    if(Object.prototype.hasOwnProperty.call(e, "npm_config_" + name))
        return true;
    try
    {
        if(e.npm_config_argv)
        {
            const parsed = JSON.parse(e.npm_config_argv);
            const cooked = parsed.cooked || parsed.original || [];
            if(cooked.some((a) => String(a) === "--" + name))
                return true;
        }
    }
    catch(err) {}
    return false;
}

/** @deprecated use shouldBumpBuild — still true when --upversion is passed (always-on now) */
function wantsUpversion(argv, env)
{
    const args = Array.isArray(argv) ? argv : [];
    if(args.includes("--upversion"))
        return true;
    return envFlag(env, "upversion");
}

function wantsNoBump(argv, env)
{
    const args = Array.isArray(argv) ? argv : [];
    if(args.includes("--no-bump"))
        return true;
    return envFlag(env, "no_bump") || envFlag(env, "nobump");
}

/** Default: bump build id unless --no-bump */
function shouldBumpBuild(argv, env)
{
    if(wantsNoBump(argv, env))
        return false;
    return true;
}

/**
 * Parse optional product version from argv / env.
 * Accepts: --version=1.6 | --version 1.6 | --set-version=1.6 | HERCULES_VERSION
 */
function parseProductVersion(argv, env)
{
    const args = Array.isArray(argv) ? argv : [];
    for(let i = 0; i < args.length; i++)
    {
        const a = String(args[i]);
        if(a.startsWith("--version="))
            return a.slice("--version=".length).trim() || null;
        if(a.startsWith("--set-version="))
            return a.slice("--set-version=".length).trim() || null;
        if((a === "--version" || a === "--set-version") && args[i + 1] != null)
            return String(args[i + 1]).trim() || null;
    }

    const e = env || process.env;
    if(e.HERCULES_VERSION && String(e.HERCULES_VERSION).trim())
        return String(e.HERCULES_VERSION).trim();
    // npm run build -- --version=1.6 → npm_config_version
    // Prefer set_version to avoid clashing with accidental npm flags
    if(e.npm_config_set_version && String(e.npm_config_set_version).trim())
        return String(e.npm_config_set_version).trim();
    if(e.npm_config_version && String(e.npm_config_version).trim())
    {
        const v = String(e.npm_config_version).trim();
        // Ignore boolean-ish values from bare --version
        if(v !== "true" && v !== "false" && /^\d+(?:\.\d+)*$/.test(v))
            return v;
    }
    return null;
}

function runBuild(argv, options)
{
    const opts = options || {};
    const bumpFn = opts.bumpFn || ((o) => require("./bump-overlay-build.js").bumpOverlayBuild(o));
    const spawn = opts.spawnSync || spawnSync;
    const exit = opts.exit || ((code) => process.exit(code));
    const log = opts.log || console.log;

    const env = opts.env || process.env;
    const doBump = shouldBumpBuild(argv, env);
    const productVersion = parseProductVersion(argv, env);

    let bumpResult = null;
    if(doBump || productVersion)
    {
        bumpResult = bumpFn({
            bumpBuild: doBump,
            productVersion: productVersion || undefined
        });
        if(doBump)
            log("Bumped OverlayText build: " + (bumpResult.oldId || "(none)") + " → " + bumpResult.newId);
        else
            log("Skipping OverlayText build bump (--no-bump)");
        if(bumpResult.newVersion)
            log("Set OverlayText version: " + (bumpResult.oldVersion || "(none)") + " → " + bumpResult.newVersion);
        else if(!productVersion)
            log("(Product Version unchanged — pass --version=x.y to set.)");
    }
    else
        log("Skipping OverlayText updates (--no-bump, no --version)");

    if(opts.skipExe)
        return { bumped: doBump, productVersion, bumpResult, status: 0 };

    const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
    const r = spawn(npmCmd, ["run", "build:exe"], {
        cwd: opts.cwd || root,
        stdio: "inherit",
        shell: true
    });
    const status = r.status == null ? 1 : r.status;
    exit(status);
    return { bumped: doBump, productVersion, bumpResult, status };
}

if(require.main === module)
    runBuild(process.argv.slice(2));

module.exports = {
    wantsUpversion,
    wantsNoBump,
    shouldBumpBuild,
    parseProductVersion,
    runBuild,
    root
};
