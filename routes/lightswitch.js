const express = require("express");
const app = express.Router();

const { verifyToken, verifyClient, userOfToken } = require("../tokenManager/tokenVerify.js");

app.get("/lightswitch/api/service/Fortnite/status", async (req, res) => {
    // the game asks with its session: for a banned account it answers "banned" and the game shows its own ban message
    const user = await userOfToken(req);

    res.json({
        "serviceInstanceId": "fortnite",
        "status": "UP",
        "message": "Fortnite is online",
        "maintenanceUri": null,
        "overrideCatalogIds": [
            "a7f138b2e51945ffbfdacc1af0541053"
        ],
        "allowedActions": [],
        "banned": !!(user && user.banned),
        "launcherInfoDTO": {
            "appName": "Fortnite",
            "catalogItemId": "4fe75bbc5a674f4f9b356b5c90567da5",
            "namespace": "fn"
        }
    });
});

app.get("/lightswitch/api/service/bulk/status", async (req, res) => {
    const user = await userOfToken(req);

    // Echo the requested service(s) like the real lightswitch does: dev-environment clients ask for
    // serviceId=FortniteReleaseTesting and treat a "fortnite" answer as a "non-game lightswitch" -> login aborts.
    let ids = req.query.serviceId || "fortnite";
    if (!Array.isArray(ids)) ids = [ids];
    res.json(ids.map(id => ({
        "serviceInstanceId": String(id).toLowerCase(),
        "status": "UP",
        "message": "fortnite is up.",
        "maintenanceUri": null,
        "overrideCatalogIds": [
            "a7f138b2e51945ffbfdacc1af0541053"
        ],
        "allowedActions": [
            "PLAY",
            "DOWNLOAD"
        ],
        "banned": !!(user && user.banned),
        "launcherInfoDTO": {
            "appName": "Fortnite",
            "catalogItemId": "4fe75bbc5a674f4f9b356b5c90567da5",
            "namespace": "fn"
        }
    })));
});

module.exports = app;