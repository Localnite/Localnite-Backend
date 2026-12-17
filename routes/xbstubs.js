const express = require("express");
const app = express.Router();

// Stubs for endpoints the Xbox One 2.3.0 client calls during sign-in. Before these existed they answered 404 and the
// console build froze right after the accesscontrol request (see xbox-loader HANDOFF_GPU_HANG.md).
app.get("/fortnite/api/accesscontrol/status", async (req, res) => {
    res.json({});
});

app.get("/account/api/epicdomains/ssodomains", async (req, res) => {
    res.json(["unrealengine.com", "unrealtournament.com", "fortnite.com", "epicgames.com"]);
});

module.exports = app;
