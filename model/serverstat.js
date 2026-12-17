const mongoose = require("mongoose");

// small counters the backend keeps between restarts (the peak number of players online...), see structs/ccu.js
const ServerStatSchema = new mongoose.Schema(
    {
        key: { type: String, required: true, unique: true },
        value: { type: Number, default: 0 },
        at: { type: Date, default: null },    // when the value was reached
        day: { type: String, default: "" }    // for a daily value, the day it counts for (local, YYYY-MM-DD)
    },
    { collection: "server_stats" }
);

module.exports = mongoose.model("ServerStat", ServerStatSchema);
