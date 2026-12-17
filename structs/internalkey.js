// The key for /internal/ and /api/admin/ routes, sent as X-Localnite-Api-Key
const crypto = require("crypto");

const key = process.env.INTERNAL_API_KEY || "";

if (!key) {
    console.warn(`\nINTERNAL_API_KEY is not set, so account creation and the admin API are disabled.
Add this line to .env in the backend's folder, give the same key to whatever calls them, then restart:

INTERNAL_API_KEY=${crypto.randomBytes(32).toString("hex")}
`);
}

// Hashed first, as timingSafeEqual needs equal lengths
const sha256 = (text) => crypto.createHash("sha256").update(text).digest();

function requireInternalKey(req, res, next) {
    if (!key) return res.status(503).json({ error: "disabled, INTERNAL_API_KEY is not set" });

    const given = String(req.headers["x-localnite-api-key"] || "");
    if (!crypto.timingSafeEqual(sha256(given), sha256(key))) return res.status(401).json({ error: "Unauthorized." });

    next();
}

// true when the request carries the right key (for routes that also accept an admin account)
requireInternalKey.check = (req) => !!key && crypto.timingSafeEqual(sha256(String(req.headers["x-localnite-api-key"] || "")), sha256(key));

module.exports = requireInternalKey;
