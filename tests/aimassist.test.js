// node tests/aimassist.test.js
// Touch aim assist strength (structs/aimassist.js): the level names, the curve values written into the DefaultGame.ini hotfix and who gets them.
// Pure functions only: does not touch the database.
const assert = require("assert");
const aim = require("../structs/aimassist.js");

assert.deepStrictEqual([0, 5, 95, 100, 145, 150, 220, 225, 300, 400].map(aim.levelName),
    ["Off", "Low", "Low", "Medium", "Medium", "High", "High", "Very high", "Aimbot-adjacent", "Aimbot-adjacent"]);

assert.ok([0, 5, 100, 400].every(aim.isValid));
assert.ok([-5, 3, 405, 100.5, "100", null, undefined].every(value => !aim.isValid(value)));

assert.deepStrictEqual(aim.curveKeys("TouchPullStrengthYawCurve", 100), [[0, 0.4], [250, 0.8], [5000, 0]], "100% is the game's own curve");
assert.deepStrictEqual(aim.curveKeys("TouchPullStrengthPitchCurve", 100), [[0, 0], [250, 0.8], [5000, 0]]);
assert.ok(aim.curveKeys("TouchPullStrengthYawCurve", 0).every(([, value]) => value === 0), "off pulls nowhere");
assert.deepStrictEqual(aim.curveKeys("TouchPullStrengthYawCurve", 400), [[0, 1.6], [250, 3.2], [5000, 0.8]]);

assert.strictEqual(aim.hotfixLines(null), "", "never set: the game is left alone");
const lines = aim.hotfixLines(200).split("\n").filter(line => line.startsWith("+CurveFloat="));
assert.strictEqual(lines.length, 6);
assert.ok(lines.includes("+CurveFloat=/Game/Input/Touch/TouchPullStrengthYawCurve.TouchPullStrengthYawCurve;RowUpdate;Curve;250;1.6"));
assert.ok(aim.hotfixLines(100).includes("[AssetHotfix]"), "a saved 100% is still sent, to undo an earlier value");

assert.ok(aim.appliesTo("FortniteGame/++Fortnite+Release-7.20-CL-4727874 Android/17"));
assert.ok(aim.appliesTo("Fortnite/++Fortnite+Release-7.30-CL-4834550 Android/17"));
assert.ok(!aim.appliesTo("Fortnite/++Fortnite+Release-7.20-CL-4727874 Windows/10.0.19045.1.0.64bit"));
assert.ok(!aim.appliesTo("Fortnite/++Fortnite+Release-5.41-CL-4363240 Android/17"));
assert.ok(!aim.appliesTo(undefined));

console.log("aimassist: ok");
