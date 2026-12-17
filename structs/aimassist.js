const fs = require("fs");
const path = require("path");
const Setting = require("../model/setting.js");

// Touch aim assist of the Season 7 mobile clients (7.20 and 7.30).
//
// The game reads it from /Game/Input/Touch/DefaultTouchInputSettings, whose PullStrengthYawCurve and PullStrengthPitchCurve give the
// strength of the pull towards a target by its distance. The backend overrides the key values of those two curves through the
// [AssetHotfix] section of DefaultGame.ini, only for Android clients. A hotfix can change the value of a key but not add or move keys.

// The strength is kept in the database (settings collection). The cloudstorage route builds DefaultGame.ini synchronously, so get() reads
// a copy held in memory: load() fills it when the database connects (and imports the old Config/aimassist.json the first time).
const KEY = "aimassist";
const OLD_FILE = path.join(__dirname, "..", "Config", "aimassist.json");

let current = null;

const STOCK = 100;          // strength is a percentage of the game's own values
const MAX = 400;
const STEP = 5;
const LONG_RANGE_FROM = 200; // above this the assist no longer fades out to nothing at long range

// from: the lowest strength with that name
const LEVELS = [
    { from: 0, name: "Off" },
    { from: 5, name: "Low" },
    { from: STOCK, name: "Medium" },
    { from: 150, name: "High" },
    { from: 225, name: "Very high" },
    { from: 300, name: "Aimbot-adjacent" }
];

// the keys of the game's own curves: [distance in cm, pull strength]
const CURVES = {
    TouchPullStrengthYawCurve: [[0, 0.4], [250, 0.8], [5000, 0]],
    TouchPullStrengthPitchCurve: [[0, 0], [250, 0.8], [5000, 0]]
};

const FAR_KEY = 5000;

function isValid(strength) {
    return Number.isInteger(strength) && strength >= 0 && strength <= MAX && strength % STEP == 0;
}

// null: never set, the game's own values are left alone
function get() {
    return current;
}

// reads the saved strength from the database into memory; the first time it imports Config/aimassist.json if there is one
async function load() {
    let doc = await Setting.findOne({ key: KEY }).lean();

    if (!doc) {
        let old = null;

        try {
            old = JSON.parse(fs.readFileSync(OLD_FILE, "utf8")).strength;
        } catch {}

        if (isValid(old)) {
            await Setting.updateOne({ key: KEY }, { $setOnInsert: { value: { strength: old } } }, { upsert: true });
            doc = await Setting.findOne({ key: KEY }).lean();
        }
    }

    current = doc && isValid(doc.value.strength) ? doc.value.strength : null;
    return current;
}

async function set(strength) {
    if (!isValid(strength)) throw new RangeError(`strength must be a whole number from 0 to ${MAX} in steps of ${STEP}`);

    await Setting.updateOne({ key: KEY }, { $set: { value: { strength: strength } } }, { upsert: true });
    current = strength;
}

function levelName(strength) {
    return LEVELS.filter(level => strength >= level.from).pop().name;
}

function curveKeys(curve, strength) {
    const multiplier = strength / STOCK;

    return CURVES[curve].map(([distance, stock]) => {
        let value = stock * multiplier;
        // the far key also holds for every distance beyond it
        if (distance == FAR_KEY && strength > LONG_RANGE_FROM) value = 0.8 * (strength - LONG_RANGE_FROM) / (MAX - LONG_RANGE_FROM);

        return [distance, Number(value.toFixed(3))];
    });
}

// The lines to add to DefaultGame.ini. They are sent at 100% too once a strength was saved: a game that is still running keeps the
// values it was last given, so leaving the lines out would not take it back to the game's own values.
function hotfixLines(strength = get()) {
    if (strength === null) return "";

    const lines = [];

    for (const curve in CURVES) {
        for (const [distance, value] of curveKeys(curve, strength)) {
            lines.push(`+CurveFloat=/Game/Input/Touch/${curve}.${curve};RowUpdate;Curve;${distance};${value}`);
        }
    }

    return `\n\n; Touch aim assist strength ${strength}% (added by the backend)\n[AssetHotfix]\n${lines.join("\n")}\n`;
}

function appliesTo(userAgent) {
    return /Release-7\.\d+.*\bAndroid\b/i.test(String(userAgent || ""));
}

module.exports = { STOCK, MAX, STEP, LEVELS, isValid, get, load, set, levelName, curveKeys, hotfixLines, appliesTo };
