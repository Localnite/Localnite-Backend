const express = require("express");
const fs = require("fs");
const app = express.Router();
const network = require("../structs/network.js");

const config = JSON.parse(fs.readFileSync("./Config/config.json").toString());

// The mobile clients' first-launch downloader asks the distribution points for CDN addresses, then fetches the manifest
// and chunks from the first one that answers. The CDN is a separate process (MobileCDN/server.js) so none of that content
// lives in this repo. Set mobileContent.distribution in config.json to where it is reachable from the phone; the real CDNs
// stay listed after it for everything it does not have.
const REAL_CDNS = [
    "https://epicgames-download1.akamaized.net/",
    "https://download.epicgames.com/",
    "https://fastly-download.epicgames.com/",
    "https://cloudflare.epicgamescdn.com/"
];

app.get("/launcher/api/public/distributionpoints/", (req, res, next) => {
    if (config.mobileContent && config.mobileContent.enabled === false) return next();

    let own = (config.mobileContent && config.mobileContent.distribution) || "http://localnite.lan:5001/";
    if (network.domain()) own = network.withHost(own, network.domain());
    res.json({ "distributions": [own, ...REAL_CDNS] });
});

module.exports = app;
