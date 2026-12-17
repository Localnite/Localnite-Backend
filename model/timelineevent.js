const mongoose = require("mongoose");

// One entry of the calendar timeline (an EventFlag the game reads) and/or a seasonal event that adds an argument to game servers. See structs/timelineevents.js.
const TimelineEventSchema = new mongoose.Schema(
    {
        label: { type: String, required: true },
        description: { type: String, default: "" },
        enabled: { type: Boolean, default: true },
        seasonal: { type: Boolean, default: false },   // shown on the seasonal events page
        eventType: { type: String, default: "" },      // e.g. "EventFlag.Frostnite", empty = no timeline flag
        seasons: { type: [Number], default: [] },      // seasons that get the flag, empty = every season
        fromBuild: { type: String, default: "" },      // first build (e.g. "3.1", "7.10") that gets the flag, empty = no limit
        builds: { type: [String], default: [] },       // exact builds as the game writes them (["3.5", "5.10"]) that get the flag; when set, fromBuild and toBuild are not used
        toBuild: { type: String, default: "" },        // last build that gets it, empty = no limit
        linkedTo: { type: String, default: "" },       // id of another entry this one follows: it is active exactly when that one is (and uses its dates)
        catalogId: { type: String, default: "" },      // the id in responses/timelineflags.json for an entry that ships with the backend
        userEdited: { type: Boolean, default: false }, // a shipped entry whose name, description, seasons or builds were changed in the panel: not refreshed from the file
        serverArg: { type: String, default: "" },      // e.g. "-ADAMANTIUM_WINTERFEST", added to the game servers listed below while active
        servers: { type: [String], default: [] },      // build keys (config.json matchmaking.ServerBuildPaths, e.g. "S7_30")
        yearly: { type: Boolean, default: false },     // repeats every year between yearlyFrom and yearlyTo (both "MM-DD", the end day included, may wrap over New Year); activeSince/activeUntil are then ignored
        yearlyFrom: { type: String, default: "" },
        yearlyTo: { type: String, default: "" },
        activeSince: { type: Date, default: () => new Date("2020-01-01T00:00:00.000Z") },
        activeUntil: { type: Date, default: () => new Date("9999-01-01T00:00:00.000Z") }
    },
    { collection: "timeline_events", timestamps: true }
);

module.exports = mongoose.model("TimelineEvent", TimelineEventSchema);
