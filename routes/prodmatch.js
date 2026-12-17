const express = require("express");
const app = express.Router();

const manager = require("../matchmaker/matchmanager.js");

// the game servers started by the match manager report here (see matchmaker/matchmanager.js), with the token they were started with

app.post("/internal/matches/:matchId/event", (req, res) => {

    const result = manager.handleEvent(req.params.matchId, req.headers["x-prod-token"], req.body && typeof req.body == "object" ? req.body : {});

    res.status(result.status).json(result.body || {});
});

app.get("/internal/matches", (req, res) => {

    res.json(manager.getStatus());
});

module.exports = app;
