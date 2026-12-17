const mongoose = require("mongoose");

// An invite key an admin made to let one person create an account (structs/invites.js)
const InviteKeySchema = new mongoose.Schema(
    {
        code: { type: String, required: true, unique: true },
        note: { type: String, default: "" },
        created: { type: Date, required: true },
        createdBy: { type: String, default: "" },
        expiresAt: { type: Date, default: null },   // null = never
        usedBy: { type: String, default: null },    // username of the account made with it; "" while somebody is signing up with it
        usedAt: { type: Date, default: null }
    },
    { collection: "invitekeys" }
);

module.exports = mongoose.model("InviteKey", InviteKeySchema);
