// Removes duplicate shipped timeline / seasonal events from the database (the same event twice, e.g. an old Winterfest next to the shipped one).
// The backend does this by itself at every start; this is for doing it by hand.
//
//   node tools/dedupe-timeline.js          shows what it would do
//   node tools/dedupe-timeline.js --apply  does it
//
// The copy somebody has set up (servers picked, enabled, edited in the panel) is kept and takes over the shipped id. Entries you added yourself
// are never touched. The backend can keep running; the panel picks the change up within a few seconds.
const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const timelineEvents = require("../structs/timelineevents.js");

const apply = process.argv.includes("--apply");
const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "Config", "config.json")).toString());

(async () => {
    await mongoose.connect(config.mongodb.database);

    const actions = await timelineEvents.dedupe(apply);

    for (const { label, keep, drop } of actions) {
        console.log(`${label}: keeping ${keep._id} (enabled ${keep.enabled}, servers ${(keep.servers || []).join(",") || "none"}), removing ${drop.map(doc => doc._id).join(", ")}`);
    }

    const removed = actions.reduce((sum, action) => sum + action.drop.length, 0);
    console.log(removed ? `${apply ? "Removed" : "Would remove"} ${removed} duplicate(s).${apply ? "" : " Run again with --apply to do it."}` : "No duplicates.");

    await mongoose.disconnect();
})().catch(err => { console.error(err.message); process.exit(1); });
