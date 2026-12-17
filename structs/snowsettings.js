const fs = require("fs");
const Setting = require("../model/setting.js");
const snow = require("../matchmaker/snow.js");
const timelineEvents = require("./timelineevents.js");

// The holiday snow settings, kept in the database and edited in the admin panel (they used to be matchmaking.Snow in config.json; that section is
// read once, to fill the database the first time, and can be deleted). The calendar maths is matchmaker/snow.js.
//
// The snow can follow an event (LinkedTo, the id of a timeline / seasonal entry): while that event is not active the level stays at Base.
const KEY = "snow";
const FIELDS = { Enabled: "boolean", Base: "level", Max: "level", RampStart: "day", RampEnd: "day", MeltStart: "day", LinkedTo: "id" };

let cache = null;
let cacheAt = 0;

function fail(message) {
    const error = new Error(message);
    error.status = 400;
    throw error;
}

function validDay(value) {
    const match = /^(\d{2})-(\d{2})$/.exec(String(value));
    if (!match) return false;

    const [month, day] = [Number(match[1]), Number(match[2])];
    const check = new Date(2024, month - 1, day);

    return check.getMonth() == month - 1 && check.getDate() == day;
}

async function get() {
    if (cache && Date.now() - cacheAt < 5000) return cache;

    let doc = await Setting.findOne({ key: KEY }).lean();

    if (!doc) {
        let old = {};

        try {
            old = JSON.parse(fs.readFileSync("./Config/config.json").toString()).matchmaking.Snow || {};
        } catch {}

        const value = { ...snow.DEFAULTS, LinkedTo: "", ...old };

        await Setting.updateOne({ key: KEY }, { $setOnInsert: { value } }, { upsert: true });
        doc = await Setting.findOne({ key: KEY }).lean();
    }

    cache = { ...snow.DEFAULTS, LinkedTo: "", ...doc.value };
    cacheAt = Date.now();

    return cache;
}

async function set(body) {
    if (!body || typeof body != "object") fail("send a JSON body");

    const next = { ...await get() };

    for (const [field, type] of Object.entries(FIELDS)) {
        const value = body[field];
        if (value === undefined) continue;

        if (type == "boolean") {
            if (typeof value != "boolean") fail(`${field} must be true or false`);
        } else if (type == "level") {
            if (typeof value != "number" || !(value >= 0 && value <= 1)) fail(`${field} must be a number from 0 to 1`);
        } else if (type == "day") {
            if (!validDay(value)) fail(`${field} must be a day like 11-01`);
        } else if (type == "id") {
            if (value !== "" && !(await timelineEvents.all()).some(event => String(event._id) == String(value))) fail("the event to follow does not exist");
        }

        next[field] = value;
    }

    await Setting.updateOne({ key: KEY }, { $set: { value: next } }, { upsert: true });
    cache = null;

    return next;
}

// { level: 0..1 or null when the snow is off, following: the entry it follows (or null), active: whether that entry is active now }
async function status(date = new Date()) {
    const settings = await get();
    const calendar = snow.snowLevel(date, { Snow: settings });
    const target = settings.LinkedTo && (await timelineEvents.all()).find(event => String(event._id) == String(settings.LinkedTo));

    if (calendar === null) return { settings, level: null, following: target ? { id: String(target._id), label: target.label } : null, active: true };
    if (!target) return { settings, level: calendar, following: null, active: true };

    const active = await timelineEvents.isActiveById(target._id);

    return { settings, level: active ? calendar : Math.min(1, Math.max(0, Number(settings.Base) || 0)), following: { id: String(target._id), label: target.label }, active };
}

// the game argument for a server started now (empty when the snow is off)
async function args(date = new Date()) {
    const { level } = await status(date);

    return level === null ? [] : [`-SNOW_LEVEL=${level.toFixed(3)}`];
}

module.exports = { get, set, status, args };
