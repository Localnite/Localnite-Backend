const express = require("express");
const app = express.Router();

const manager = require("../matchmaker/matchmanager.js");

// the game servers started by the match manager report here (see matchmaker/matchmanager.js), with the token they were started with

app.post("/internal/matches/:matchId/event", async (req, res) => {

    const result = manager.handleEvent(req.params.matchId, req.headers["x-prod-token"], req.body && typeof req.body == "object" ? req.body : {});

    const body = result.body || {};

    // a "stats" report: the challenges it moved go back to the game server (Reboot questStats.h, ShowProgress). The game server stops
    // waiting after 3 seconds, so answer before that: a slow database only costs the pop-up, the progress itself is saved either way.
    if (result.progress) {
        let timer = null;
        const late = new Promise(resolve => { timer = setTimeout(() => resolve([]), 2000); });

        body.progress = await Promise.race([result.progress, late]);
        clearTimeout(timer);
    }

    res.status(result.status).json(body);
});

app.get("/internal/matches", (req, res) => {

    res.json(manager.getStatus());
});

module.exports = app;
