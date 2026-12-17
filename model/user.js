const mongoose = require("mongoose");

const UserSchema = new mongoose.Schema(
    {
        created: { type: Date, required: true },
        banned: { type: Boolean, default: false },
        banReason: { type: String, default: "" },
        bannedUntil: { type: Date, default: null }, // null while banned = permanent
        bannedAt: { type: Date, default: null },
        banCategory: { type: String, default: "" },   // id of the reason in structs/banreasons.js, "custom" or empty
        admin: { type: Boolean, default: false },   // may use the admin panel, only set from the panel with the API key
        accountId: { type: String, required: true, unique: true },
        username: { type: String, required: true, unique: true },
        username_lower: { type: String, required: true, unique: true },
        email: { type: String, required: true, unique: true },
        password: { type: String, required: true },
        matchmakingId: { type: String, required: true, unique: true},
    },
    {
        collection: "users"
    }
)

const model = mongoose.model('UserSchema', UserSchema);

module.exports = model;