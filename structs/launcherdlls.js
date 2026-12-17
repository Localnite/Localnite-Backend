const fs = require("fs");
const path = require("path");

// The redirect dll and the server dll sit next to the launcher and may have any name.
// RedirectDll / ServerDll in the matchmaking config name them (file names next to the launcher); without them:
//   - a dll whose name says what it is wins (tellurium|redirect, reboot|server),
//   - otherwise the one dll that is left once the other one is known is used.
// find(dir, config, need) => { redirect, server } (file names) or { error }. "need" lists what the caller uses ("redirect", "server").
const HINTS = { redirect: /tellurium|redirect/i, server: /reboot|server/i };
const KEYS = { redirect: "RedirectDll", server: "ServerDll" };

function find(dir, config, need = ["redirect", "server"]) {
    let dlls;
    try { dlls = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith(".dll")); }
    catch { dlls = []; }

    const found = {};

    for (const role of need) {
        const configured = config && config[KEYS[role]];
        if (!configured) continue;
        const name = path.basename(String(configured));
        if (!fs.existsSync(path.join(dir, name))) return { error: `${name} (${KEYS[role]}) is not next to the launcher` };
        found[role] = name;
    }

    const free = () => dlls.filter(f => !Object.values(found).includes(f));

    for (const role of need) {
        if (found[role]) continue;
        const other = need.find(o => o != role);
        // a name that only fits the other role does not count here
        const fitting = free().filter(f => HINTS[role].test(f) && !(other && !found[other] && HINTS[other].test(f) && !HINTS[role].test(f)));
        if (fitting.length == 1) found[role] = fitting[0];
    }

    for (const role of need) {
        if (found[role]) continue;
        const left = free();
        const unresolved = need.filter(o => !found[o]).length;
        if (left.length == 1 && unresolved == 1) found[role] = left[0];
    }

    const missing = need.filter(o => !found[o]);
    if (missing.length) {
        const names = missing.map(o => `the ${o} dll (${KEYS[o]})`).join(" and ");
        return { error: dlls.length ? `cannot tell which dll next to the launcher is ${names} (found: ${dlls.join(", ")}); set ${missing.map(o => KEYS[o]).join(" and ")}` : "no dll is next to the launcher" };
    }

    return found;
}

module.exports = { find };
