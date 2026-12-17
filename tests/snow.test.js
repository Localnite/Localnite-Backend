// node tests/snow.test.js
// The holiday snow level the backend gives its game servers (matchmaker/snow.js): Base before 1 November, an even ramp to Max on 1 December
// (the fill date), Max until melting begins on 25 December, then an even melt back to Base on 1 January. The -SNOW_LEVEL argument is built from it.
const assert = require("assert");
const { snowLevel, snowArgs } = require("../matchmaker/snow.js");

const near = (a, b) => Math.abs(a - b) < 0.001;
const at = (y, m, d, h = 0) => new Date(y, m - 1, d, h);

// defaults (no Snow section in the config)
assert.strictEqual(snowLevel(at(2026, 10, 31, 23), {}), 0, "base before 1 November");
assert.strictEqual(snowLevel(at(2026, 11, 1), {}), 0, "base at the very start of the ramp");
assert.ok(near(snowLevel(at(2026, 11, 16), {}), 15 / 30), "half way through November is about half");
assert.ok(near(snowLevel(at(2026, 11, 9), {}), 8 / 30), "9 November");
assert.strictEqual(snowLevel(at(2026, 12, 1), {}), 1, "max on the fill date, 1 December");
assert.strictEqual(snowLevel(at(2026, 12, 24, 23), {}), 1, "still max the day before melting");
assert.strictEqual(snowLevel(at(2026, 12, 25), {}), 1, "max when melting begins");
assert.ok(near(snowLevel(at(2026, 12, 28, 12), {}), 0.5), "half melted halfway through the melt");
assert.strictEqual(snowLevel(at(2027, 1, 1), {}), 0, "base again from 1 January");

// the level only rises during the fill ramp
let previous = -1;
for (let day = 1; day <= 30; day++) {
    const level = snowLevel(at(2026, 11, day, 12), {});
    assert.ok(level > previous && level >= 0 && level <= 1, `rises on 11-${day}`);
    previous = level;
}

// the level only falls during the melt
previous = 2;
for (let day = 25; day <= 31; day++) {
    const level = snowLevel(at(2026, 12, day, 12), {});
    assert.ok(level < previous && level >= 0 && level <= 1, `falls on 12-${day}`);
    previous = level;
}

// configured
const cfg = { Snow: { Base: 0.2, Max: 0.8, RampStart: "11-01", RampEnd: "12-01" } };
assert.ok(near(snowLevel(at(2026, 10, 1), cfg), 0.2), "configured base");
assert.ok(near(snowLevel(at(2026, 11, 16), cfg), 0.2 + 0.6 * 15 / 30), "configured ramp");
assert.ok(near(snowLevel(at(2026, 12, 2), cfg), 0.8), "configured max");
assert.ok(near(snowLevel(at(2026, 12, 21), cfg), 0.8), "configured melt still uses the default 25 December");
assert.strictEqual(snowLevel(at(2026, 12, 2), { Snow: { Max: 5 } }), 1, "max is capped at 1");
assert.strictEqual(snowLevel(at(2026, 11, 16), { Snow: { Enabled: false } }), null, "turned off");

// the melt date is independent of the fill date
const earlyMelt = { Snow: { MeltStart: "12-10" } };
assert.strictEqual(snowLevel(at(2026, 12, 9), earlyMelt), 1, "still max before an earlier melt date");
assert.ok(near(snowLevel(at(2026, 12, 21), earlyMelt), 0.5), "halfway through an earlier melt");
assert.strictEqual(snowLevel(at(2026, 12, 20), { Snow: { MeltStart: "12-01" } }), 1, "melt at/before the fill date keeps max until January");

// the argument
assert.deepStrictEqual(snowArgs({}, at(2026, 12, 5)), ["-SNOW_LEVEL=1.000"]);
assert.deepStrictEqual(snowArgs({}, at(2026, 12, 26)), ["-SNOW_LEVEL=0.857"]);
assert.deepStrictEqual(snowArgs({}, at(2026, 6, 5)), ["-SNOW_LEVEL=0.000"]);
assert.deepStrictEqual(snowArgs({ Snow: { Enabled: false } }, at(2026, 12, 5)), []);

console.log("snow: all tests passed");
