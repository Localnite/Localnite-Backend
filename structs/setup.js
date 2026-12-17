const Setting = require("../model/setting.js");
const User = require("../model/user.js");

// First start of a new backend: the setup page at / walks through making the owner's admin account and the Host account that runs the game
// servers (routes/setup.js). The step is kept in the database ("setup" setting: "admin" -> "host" -> "done"). A database that already has
// accounts belongs to a backend that was set up by hand, so it counts as done.
//
// The Host account's login is kept in the database too ("host" setting) and the launchers (matchmaker/matchmanager.js, stwlauncher.js)
// use it. They are synchronous, so a copy is held in memory (load()). An older config.json with matchmaking.HostUsername / HostPassword
// is imported into the database the first time and not read again.

const SETUP = "setup";
const HOST = "host";

let hostCache = null;

async function step() {
    let doc = await Setting.findOne({ key: SETUP }).lean();

    if (!doc) {
        const value = { step: (await User.estimatedDocumentCount()) > 0 ? "done" : "admin" };

        await Setting.updateOne({ key: SETUP }, { $setOnInsert: { value } }, { upsert: true });
        doc = await Setting.findOne({ key: SETUP }).lean();
    }

    return doc.value.step;
}

async function setStep(next) {
    await Setting.updateOne({ key: SETUP }, { $set: { value: { step: next } } }, { upsert: true });
}

async function needed() {
    return (await step()) != "done";
}

async function saveHost(login) {
    await Setting.updateOne({ key: HOST }, { $set: { value: login } }, { upsert: true });
    hostCache = login;
}

function oldConfigLogin() {
    try {
        const mm = JSON.parse(require("fs").readFileSync("./Config/config.json").toString()).matchmaking;

        return mm.HostUsername && mm.HostPassword ? { username: mm.HostUsername, email: mm.HostUsername, password: mm.HostPassword } : null;
    } catch {
        return null;
    }
}

async function load() {
    let doc = await Setting.findOne({ key: HOST }).lean();

    if (!doc) {
        const old = oldConfigLogin();

        if (old) {
            await Setting.updateOne({ key: HOST }, { $setOnInsert: { value: old } }, { upsert: true });
            doc = await Setting.findOne({ key: HOST }).lean();
        }
    }

    hostCache = doc && doc.value && doc.value.email && doc.value.password ? doc.value : null;

    await step();
    return hostCache;
}

// { email, password } the game servers log in with, or null before the setup made the Host account
function hostLogin() {
    return hostCache ? { email: hostCache.email, password: hostCache.password } : null;
}

// tests
function setHostForTests(login) {
    hostCache = login;
}

module.exports = { step, setStep, needed, saveHost, load, hostLogin, setHostForTests };
