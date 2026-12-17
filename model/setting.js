const mongoose = require("mongoose");

// settings kept in the database that the admin panel edits (the snow level: structs/snowsettings.js)
const SettingSchema = new mongoose.Schema(
    { key: { type: String, required: true, unique: true }, value: { type: Object, default: {} } },
    { collection: "settings", minimize: false }
);

module.exports = mongoose.model("Setting", SettingSchema);
