const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { find } = require("../structs/launcherdlls.js");

const make = names => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "dlls-")); for (const n of names) fs.writeFileSync(path.join(d, n), ""); return d; };

assert.deepStrictEqual(find(make(["Tellurium.dll", "Project Reboot 3.0.dll", "launcher"]), {}), { redirect: "Tellurium.dll", server: "Project Reboot 3.0.dll" });
assert.deepStrictEqual(find(make(["a.dll", "gameserver.dll"]), {}), { redirect: "a.dll", server: "gameserver.dll" });          // server by hint, redirect is what is left
assert.deepStrictEqual(find(make(["redirect-x.dll", "foo.dll"]), {}), { redirect: "redirect-x.dll", server: "foo.dll" });    // redirect by hint
assert.deepStrictEqual(find(make(["x.dll", "y.dll"]), { RedirectDll: "y.dll" }), { redirect: "y.dll", server: "x.dll" });    // configured
assert.deepStrictEqual(find(make(["x.dll", "y.dll"]), {}, ["redirect"]).error != null, true);                                 // ambiguous
assert.deepStrictEqual(find(make(["only.dll"]), {}, ["redirect"]), { redirect: "only.dll" });
assert.ok(find(make(["x.dll"]), { ServerDll: "nope.dll" }).error.includes("ServerDll"));
assert.ok(find(make([]), {}).error);
console.log("launcher dlls ok");
