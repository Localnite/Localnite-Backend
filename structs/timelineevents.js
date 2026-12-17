const fs = require("fs");
const path = require("path");
const log = require("./log.js");
const TimelineEvent = require("../model/timelineevent.js");

// The calendar timeline and the seasonal events, kept in the database and edited from the admin panel.
//
// An entry can be a timeline flag (what the game reads from /fortnite/api/calendar/v1/timeline), a seasonal event that adds an argument
// to the game servers of the builds it is set for (e.g. -ADAMANTIUM_WINTERFEST), or both. Entries are active between activeSince and activeUntil.

const FOREVER = "9999-01-01T00:00:00.000Z";
const LONG_AGO = "2020-01-01T00:00:00.000Z";
const BUILD_KEY = /^S\d+_\d+$/;

const CATALOG_FILE = path.join(__dirname, "..", "responses", "timelineflags.json");
// what a shipped entry defines; the enabled switch, the dates and the servers belong to whoever runs the backend
const DEFINED = ["label", "description", "eventType", "seasons", "builds", "fromBuild", "toBuild", "serverArg", "linkedTo"];
const EPSILON = 1e-9;

let cache = null;
let cacheAt = 0;

function invalidate() {
    cache = null;
}

// the build keys that have a folder in config.json (matchmaking.ServerBuildPaths), or null when the config can not be read
function buildKeys() {
    try {
        const paths = JSON.parse(fs.readFileSync("./Config/config.json").toString()).matchmaking.ServerBuildPaths;
        if (!paths || typeof paths != "object") return null;

        return Object.keys(paths).filter(key => BUILD_KEY.test(key) && typeof paths[key] == "string" && paths[key].length > 0);
    } catch {
        return null;
    }
}

// A build key that left config.json is taken out of the entries that listed it.
async function pruneServers() {
    const keys = buildKeys();
    if (!keys) return;

    const result = await TimelineEvent.updateMany({ servers: { $elemMatch: { $nin: keys } } }, { $pull: { servers: { $nin: keys } } });
    if (result.modifiedCount) invalidate();
}

let catalogFile = CATALOG_FILE; // tests use their own

// A build is text, exactly as the game writes it ("3.5", "5.10", "7.30"): a number could not tell 5.10 from 5.1. It is only compared as a number.
const BUILD = /^\d{1,3}\.\d{1,3}$/;

// text for a build a number was given for (an older entry, or a number in timelineflags.json): two digits after the dot from Season 5 on
function buildFromNumber(value) {
    if (!(value > 0)) return "";

    return value >= 5 ? value.toFixed(2) : Number.isInteger(value) ? value.toFixed(1) : String(value);
}

function buildText(value) {
    if (typeof value == "number") return buildFromNumber(value);

    return typeof value == "string" ? value.trim() : "";
}

function catalog() {
    return JSON.parse(fs.readFileSync(catalogFile).toString()).events || [];
}

function definition(entry) {
    return {
        label: entry.label,
        description: entry.description || "",
        eventType: entry.eventType || "",
        seasons: entry.seasons || [],
        builds: (entry.builds || []).map(buildText).filter(Boolean),
        fromBuild: buildText(entry.fromBuild),
        toBuild: buildText(entry.toBuild),
        serverArg: entry.serverArg || ""
    };
}

// whether a database entry from before the catalog is the same event as a shipped one: the same event key in the same seasons, or for an
// event that only has a server argument (Winterfest...) the same argument
function sameEvent(doc, entry) {
    if (entry.eventType) return doc.eventType == entry.eventType && JSON.stringify(doc.seasons) == JSON.stringify(entry.seasons || []);

    return !!entry.serverArg && !doc.eventType && doc.serverArg == entry.serverArg;
}

// What a shipped entry follows: "linkedTo" in the file is the id of another shipped entry. ids: catalog id -> database id. A link to an entry that
// is missing, or that follows another one itself, is ignored.
function shippedLink(entry, ids) {
    if (!entry.linkedTo) return "";

    const target = catalog().find(other => other.id == entry.linkedTo);

    if (!target || target.id == entry.id || target.linkedTo || !ids.has(target.id)) {
        log.error(`Timeline: ${entry.id} is linked to ${entry.linkedTo} in timelineflags.json, which does not work (it must be another entry that follows nothing)`);
        return "";
    }

    return ids.get(target.id);
}

function shippedIds(docs) {
    return new Map(docs.filter(doc => doc.catalogId).map(doc => [doc.catalogId, String(doc._id)]));
}

// The entries that ship with the backend (responses/timelineflags.json) are added when they are missing, and their definition is refreshed
// while nobody has edited it. An entry that was made from the old built-in list (no catalogId) is taken over by its event key.
// Builds used to be stored as numbers (5.10 as 5.1). They become text the way the game writes them.
async function migrateBuilds() {
    const collection = TimelineEvent.collection;
    const old = await collection.find({ $or: [{ builds: { $elemMatch: { $type: "number" } } }, { fromBuild: { $type: "number" } }, { toBuild: { $type: "number" } }] }).toArray();

    for (const doc of old) {
        await collection.updateOne({ _id: doc._id }, { $set: {
            builds: (doc.builds || []).map(buildText).filter(Boolean),
            fromBuild: buildText(doc.fromBuild),
            toBuild: buildText(doc.toBuild)
        } });
    }
}

async function syncCatalog() {
    await migrateBuilds();

    const docs = await TimelineEvent.find().lean();

    for (const entry of catalog()) {
        const doc = docs.find(d => d.catalogId == entry.id) || docs.find(d => !d.catalogId && sameEvent(d, entry));

        if (!doc) {
            await TimelineEvent.create({
                ...definition(entry),
                catalogId: entry.id,
                enabled: entry.enabled !== false,
                seasonal: entry.seasonal === true,
                yearly: !!entry.yearlyFrom,
                yearlyFrom: entry.yearlyFrom || "",
                yearlyTo: entry.yearlyTo || ""
            });
        } else if (!doc.catalogId) {
            await TimelineEvent.updateOne({ _id: doc._id }, { $set: { ...definition(entry), catalogId: entry.id, userEdited: false } });
        } else if (!doc.userEdited) {
            await TimelineEvent.updateOne({ _id: doc._id }, { $set: definition(entry) });
        }
    }

    // the links the file gives, now that every entry exists; an entry edited in the panel keeps the link it was given there
    const fresh = await TimelineEvent.find().lean();
    const ids = shippedIds(fresh);

    for (const entry of catalog()) {
        const doc = fresh.find(d => d.catalogId == entry.id);

        // an entry the file does not link is left as it is, so a link made in the panel is never undone by an update
        if (!entry.linkedTo || !doc || doc.userEdited) continue;

        const wanted = shippedLink(entry, ids);
        if ((doc.linkedTo || "") != wanted) await TimelineEvent.updateOne({ _id: doc._id }, { $set: { linkedTo: wanted } });
    }
}

// higher = more likely the copy to keep: servers picked, enabled, edited in the panel, then the one that already has the shipped id
function keepScore(doc) {
    const touched = new Date(doc.updatedAt).getTime() - new Date(doc.createdAt).getTime() > 2000;

    return (doc.servers || []).length * 8 + (doc.enabled ? 4 : 0) + (touched ? 2 : 0) + (doc.catalogId ? 1 : 0);
}

// Removes duplicates of the shipped events (the same event twice, e.g. one from an older version next to the shipped copy). The copy somebody has
// set up is kept and takes over the shipped id. Entries of your own are never touched. With apply false it only reports. Runs at every start.
async function dedupe(apply = true) {
    const docs = await TimelineEvent.find().lean();
    const actions = [];

    for (const entry of catalog()) {
        const same = docs.filter(doc => doc.catalogId == entry.id || (!doc.catalogId && sameEvent(doc, entry)));
        if (same.length < 2) continue;

        same.sort((a, b) => keepScore(b) - keepScore(a) || new Date(a.createdAt) - new Date(b.createdAt));

        const [keep, ...drop] = same;
        actions.push({ id: entry.id, label: entry.label, keep, drop });

        if (!apply) continue;

        if (!keep.catalogId) await TimelineEvent.updateOne({ _id: keep._id }, { $set: { catalogId: entry.id } });
        await TimelineEvent.updateMany({ linkedTo: { $in: drop.map(doc => String(doc._id)) } }, { $set: { linkedTo: String(keep._id) } });
        await TimelineEvent.deleteMany({ _id: { $in: drop.map(doc => doc._id) } });
    }

    if (apply && actions.length) invalidate();

    return actions;
}

// puts a shipped entry back to what the file says
async function reset(id) {
    const doc = await TimelineEvent.findById(id).lean().catch(() => null);
    if (!doc) return null;

    const entry = doc.catalogId && catalog().find(e => e.id == doc.catalogId);
    if (!entry) fail("only entries that ship with the backend can be reset");

    invalidate();

    const linkedTo = shippedLink(entry, shippedIds(await TimelineEvent.find().lean()));
    const updated = await TimelineEvent.findByIdAndUpdate(id, { $set: { ...definition(entry), linkedTo, userEdited: false } }, { new: true }).lean();

    return withWindow(updated, await byIdMap());
}

let seeding = null;

function ensureSeeded() {
    return seeding || (seeding = syncCatalog().then(() => dedupe()).then(actions => {
        const removed = actions.reduce((sum, action) => sum + action.drop.length, 0);
        if (removed) log.backend(`Timeline: removed ${removed} duplicate event(s): ${actions.map(action => action.label).join(", ")}`);
    }).catch(err => { seeding = null; throw err; }));
}

async function all() {
    if (cache && Date.now() - cacheAt < 5000) return cache;

    await ensureSeeded();
    await pruneServers();

    cache = await TimelineEvent.find().sort({ createdAt: 1, _id: 1 }).lean();
    cacheAt = Date.now();

    return cache;
}

// "MM-DD" -> [month, day], or null when it is not a real calendar day
function monthDay(value) {
    const match = /^(\d{2})-(\d{2})$/.exec(String(value));
    if (!match) return null;

    const [month, day] = [Number(match[1]), Number(match[2])];
    const check = new Date(2024, month - 1, day); // a leap year, so 02-29 is allowed

    return check.getMonth() == month - 1 && check.getDate() == day ? [month, day] : null;
}

// The window the entry is (or next will be) active in. A yearly entry repeats on the same days every year, in the server's local time:
// it starts at the beginning of its first day and ends at the end of its last day, and may run over New Year (12-14 to 01-03).
function occurrence(event, now = Date.now()) {
    if (!event.yearly) return { since: new Date(event.activeSince), until: new Date(event.activeUntil) };

    const [fromMonth, fromDay] = monthDay(event.yearlyFrom) || [1, 1];
    const [toMonth, toDay] = monthDay(event.yearlyTo) || [12, 31];
    const wraps = fromMonth * 100 + fromDay > toMonth * 100 + toDay;
    const year = new Date(now).getFullYear();

    for (const start of [year - 1, year, year + 1]) {
        const since = new Date(start, fromMonth - 1, fromDay);
        const until = new Date(wraps ? start + 1 : start, toMonth - 1, toDay + 1);

        if (now < until.getTime()) return { since, until };
    }
}

// the entry an entry follows (a link goes one step: an entry that is followed does not follow another)
function parentOf(event, byId) {
    const parent = event.linkedTo && byId && byId.get(String(event.linkedTo));

    return parent && !parent.linkedTo ? parent : null;
}

// byId: Map of every entry by id, needed to follow links
function isActive(event, now = Date.now(), byId = null) {
    if (!event.enabled) return false;

    const parent = parentOf(event, byId);
    if (parent) return isActive(parent, now);

    const { since, until } = occurrence(event, now);

    return since.getTime() <= now && now < until.getTime();
}

// the dates a client or a server goes by: the ones of the entry this one follows, else its own
function windowOf(event, byId, now = Date.now()) {
    return occurrence(parentOf(event, byId) || event, now);
}

async function byIdMap() {
    return new Map((await all()).map(event => [String(event._id), event]));
}

// whether an entry is active now, by its id (the snow follows an event this way)
async function isActiveById(id) {
    const byId = await byIdMap();
    const event = byId.get(String(id));

    return !!event && isActive(event, Date.now(), byId);
}

// whether a client build gets the entry: a list of exact builds when it has one, else the from / to range
function buildMatches(event, build) {
    if (event.builds && event.builds.length) return event.builds.some(listed => Math.abs(Number(listed) - build) < EPSILON);

    return (!event.fromBuild || build >= Number(event.fromBuild) - EPSILON) && (!event.toBuild || build <= Number(event.toBuild) + EPSILON);
}

// the activeEvents of the timeline for a client (memory = functions.GetVersionInfo)
async function activeEventsFor(memory) {
    const byId = await byIdMap();

    return (await all())
        .filter(event => event.eventType && event.enabled && (!event.linkedTo || !parentOf(event, byId) || parentOf(event, byId).enabled))
        .filter(event => event.seasons.length == 0 || event.seasons.includes(memory.season))
        .filter(event => buildMatches(event, memory.build))
        .map(event => {
            const { since, until } = windowOf(event, byId);

            return { eventType: event.eventType, activeUntil: until.toISOString(), activeSince: since.toISOString() };
        });
}

// the arguments for the game server of a build, only from the entries that are active now
async function serverArgsFor(key) {
    const byId = await byIdMap();

    return [...new Set((await all()).filter(event => event.serverArg && event.servers.includes(key) && isActive(event, Date.now(), byId)).map(event => event.serverArg))];
}

function fail(message) {
    const error = new Error(message);
    error.status = 400;
    throw error;
}

function text(value, name, max) {
    if (typeof value != "string") fail(`${name} must be text`);
    value = value.trim();
    if (value.length > max) fail(`${name} is too long`);

    return value;
}

function date(value, name, fallback) {
    if (value === null || value === "" || value === undefined) return new Date(fallback);

    const parsed = new Date(value);
    if (isNaN(parsed.getTime())) fail(`${name} is not a valid date`);

    return parsed;
}

// checks the body of a create / update, returns only the fields it holds
function clean(body, creating) {
    if (!body || typeof body != "object") fail("send a JSON body");

    const out = {};

    if (body.label !== undefined || creating) {
        out.label = text(body.label, "the name", 80);
        if (!out.label) fail("give it a name");
    }

    if (body.description !== undefined) out.description = text(body.description, "the description", 300);
    if (body.enabled !== undefined) out.enabled = body.enabled === true;
    if (body.seasonal !== undefined && creating) out.seasonal = body.seasonal === true;

    if (body.eventType !== undefined) {
        let eventType = text(body.eventType, "the event key", 80);

        if (eventType && !/^[A-Za-z0-9_.]+$/.test(eventType)) fail("the event key can only hold letters, numbers, _ and .");
        if (eventType && !eventType.includes(".")) eventType = `EventFlag.${eventType}`;

        out.eventType = eventType;
    }

    if (body.seasons !== undefined) {
        if (!Array.isArray(body.seasons) || !body.seasons.every(season => Number.isInteger(season) && season >= 0 && season < 100)) fail("seasons must be whole numbers");
        out.seasons = [...new Set(body.seasons)].sort((a, b) => a - b);
    }

    if (body.fromBuild !== undefined) {
        const build = buildText(body.fromBuild);
        if (build && !BUILD.test(build)) fail("the first build is written like 3.5 or 5.10");
        out.fromBuild = build;
    }

    if (body.builds !== undefined) {
        if (!Array.isArray(body.builds)) fail("builds must be a list such as 3.5, 5.10");

        const builds = body.builds.map(buildText);
        if (!builds.every(build => BUILD.test(build))) fail("builds are written like 3.5 or 5.10");

        out.builds = [...new Set(builds)].sort((a, b) => Number(a) - Number(b));
    }

    if (body.toBuild !== undefined) {
        const build = buildText(body.toBuild);
        if (build && !BUILD.test(build)) fail("the last build is written like 3.5 or 5.10");
        out.toBuild = build;
    }

    if (body.serverArg !== undefined) {
        const arg = text(body.serverArg, "the server argument", 80);

        if (arg && !/^-[A-Za-z0-9_.=]+$/.test(arg)) fail("a server argument starts with - and holds letters, numbers, _ . or =");

        out.serverArg = arg;
    }

    if (body.servers !== undefined) {
        if (!Array.isArray(body.servers) || !body.servers.every(key => typeof key == "string" && BUILD_KEY.test(key))) fail("servers must be build keys such as S7_30");

        const known = buildKeys();
        if (known && body.servers.some(key => !known.includes(key))) fail("a server is not in config.json");

        out.servers = [...new Set(body.servers)];
    }

    if (body.linkedTo !== undefined) {
        if (body.linkedTo !== "" && !/^[a-f0-9]{24}$/i.test(String(body.linkedTo))) fail("the event to follow is not valid");
        out.linkedTo = String(body.linkedTo);
    }

    if (body.yearly !== undefined) out.yearly = body.yearly === true;

    for (const [field, name] of [["yearlyFrom", "the first day"], ["yearlyTo", "the last day"]]) {
        if (body[field] === undefined) continue;
        if (body[field] !== "" && !monthDay(body[field])) fail(`${name} must be a day of the year like 12-14`);

        out[field] = body[field];
    }

    if (body.activeSince !== undefined || creating) out.activeSince = date(body.activeSince, "the start date", LONG_AGO);
    if (body.activeUntil !== undefined || creating) out.activeUntil = date(body.activeUntil, "the end date", FOREVER);

    return out;
}

// An entry follows one other entry, which does not follow another one itself, and nothing follows an entry that follows. Not itself.
async function checkLink(id, linkedTo) {
    if (!linkedTo) return;

    if (id && String(id) == String(linkedTo)) fail("an event can not follow itself");

    const parent = await TimelineEvent.findById(linkedTo).lean().catch(() => null);
    if (!parent) fail("the event to follow does not exist");
    if (parent.linkedTo) fail(`${parent.label} follows another event, follow that one instead`);
    if (id && await TimelineEvent.exists({ linkedTo: String(id) })) fail("other events follow this one, so it can not follow another");
}

async function create(body) {
    const fields = clean(body, true);
    if (!fields.eventType && !fields.serverArg) fail("give it an event key, a server argument, or both");
    if (fields.yearly && (!fields.yearlyFrom || !fields.yearlyTo)) fail("a yearly event needs a first and a last day");
    if (fields.fromBuild && fields.toBuild && Number(fields.fromBuild) > Number(fields.toBuild)) fail("the first build is after the last build");

    await checkLink(null, fields.linkedTo);

    invalidate();

    const created = (await TimelineEvent.create(fields)).toObject();

    invalidate();

    return withWindow(created, await byIdMap());
}

async function update(id, body) {
    const fields = clean(body, false);
    const event = await TimelineEvent.findById(id).lean().catch(() => null);
    if (!event) return null;

    const merged = { ...event, ...fields };
    if (!merged.eventType && !merged.serverArg) fail("it needs an event key or a server argument");
    if (merged.yearly && (!merged.yearlyFrom || !merged.yearlyTo)) fail("a yearly event needs a first and a last day");

    if (merged.fromBuild && merged.toBuild && Number(merged.fromBuild) > Number(merged.toBuild)) fail("the first build is after the last build");

    if (fields.linkedTo !== undefined) await checkLink(id, fields.linkedTo);

    // a shipped entry whose definition was changed is no longer refreshed from the file
    if (event.catalogId && DEFINED.some(field => fields[field] !== undefined && JSON.stringify(fields[field]) != JSON.stringify(event[field]))) fields.userEdited = true;

    invalidate();

    const updated = await TimelineEvent.findByIdAndUpdate(id, { $set: fields }, { new: true }).lean();

    invalidate();

    return withWindow(updated, await byIdMap());
}

async function remove(id) {
    const event = await TimelineEvent.findById(id).lean().catch(() => null);
    if (event && event.catalogId) fail("an entry that ships with the backend can not be deleted, turn it off instead");

    invalidate();

    const removed = !!(await TimelineEvent.findByIdAndDelete(id).catch(() => null));

    // what followed it follows nothing now, keeping its own dates
    if (removed) await TimelineEvent.updateMany({ linkedTo: String(id) }, { $set: { linkedTo: "" } });

    return removed;
}

// for the admin panel: the entry with the window it is (or next will be) active in
function withWindow(event, byId = null) {
    const { since, until } = windowOf(event, byId);

    return { ...event, window: { since: since.toISOString(), until: until.toISOString() } };
}

async function allWithWindows() {
    const byId = await byIdMap();

    return (await all()).map(event => withWindow(event, byId));
}

module.exports = { all, allWithWindows, reset, dedupe, isActiveById, _setCatalogFile(file) { catalogFile = file || CATALOG_FILE; }, activeEventsFor, serverArgsFor, create, update, remove, buildKeys, pruneServers, isActive };
