const ServerStat = require("../model/serverstat.js");

// Peak concurrent users: how many accounts are connected to the backend at once. The count is read every few seconds and the highest one is
// kept, for all time and for today, so it survives restarts.
const SAMPLE_MS = 5000;

let allTime = { value: 0, at: null };
let today = { value: 0, at: null, day: "" };
let timer = null;

const dayOf = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

// players only: the Host account the game servers log in with does not count
function online() {
    const host = require("./setup.js").hostAccountId();

    return new Set((global.Clients || []).map(client => client.accountId).filter(id => id != host)).size;
}

async function sample() {
    const now = new Date();
    const count = online();
    const day = dayOf(now);

    if (today.day != day) today = { value: 0, at: null, day };

    if (count > today.value) {
        today = { value: count, at: now, day };
        await ServerStat.updateOne({ key: "peakToday" }, { $set: { value: count, at: now, day } }, { upsert: true });
    }

    if (count > allTime.value) {
        allTime = { value: count, at: now };
        await ServerStat.updateOne({ key: "peakAllTime" }, { $set: { value: count, at: now } }, { upsert: true });
    }
}

async function start() {
    if (timer) return;

    const saved = await ServerStat.find({ key: { $in: ["peakAllTime", "peakToday"] } }).lean();
    const all = saved.find(stat => stat.key == "peakAllTime");
    const day = saved.find(stat => stat.key == "peakToday");

    if (all) allTime = { value: all.value, at: all.at };
    if (day && day.day == dayOf(new Date())) today = { value: day.value, at: day.at, day: day.day };

    timer = setInterval(() => sample().catch(() => {}), SAMPLE_MS);
    timer.unref();
    sample().catch(() => {});
}

// what the admin panel shows
function peaks() {
    const day = dayOf(new Date());

    return {
        allTime: { value: allTime.value, at: allTime.at },
        today: { value: today.day == day ? today.value : 0, at: today.day == day ? today.at : null }
    };
}

module.exports = { start, online, peaks, sample, _reset() { allTime = { value: 0, at: null }; today = { value: 0, at: null, day: "" }; if (timer) { clearInterval(timer); timer = null; } } };
