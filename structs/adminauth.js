const jwt = require("jsonwebtoken");
const User = require("../model/user.js");
const internalKey = require("./internalkey.js");

// Who may use the admin panel: whoever sends the INTERNAL_API_KEY, or a logged in account marked as admin.
// Accounts are marked as admin from the panel, and only while signed in with the key (requireKey).

const COOKIE = "admin_session";
const COOKIE_PATH = "/api/admin";
const SESSION_HOURS = 8;

function readCookie(req) {
    for (const part of String(req.headers.cookie || "").split(";")) {
        const [name, ...value] = part.trim().split("=");
        if (name == COOKIE) return decodeURIComponent(value.join("="));
    }
}

function setSession(res, accountId) {
    const token = jwt.sign({ accountId, admin: true }, global.JWT_SECRET, { expiresIn: `${SESSION_HOURS}h` });
    res.setHeader("Set-Cookie", `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=${COOKIE_PATH}; Max-Age=${SESSION_HOURS * 3600}`);
}

function clearSession(res) {
    res.setHeader("Set-Cookie", `${COOKIE}=; HttpOnly; SameSite=Strict; Path=${COOKIE_PATH}; Max-Age=0`);
}

async function requireAdmin(req, res, next) {
    if (internalKey.check(req)) {
        req.admin = { via: "key" };
        return next();
    }

    // the cookie is not sent from other sites (SameSite) and a post also needs a header a form can not set
    if (req.method != "GET" && req.headers["x-requested-with"] != "admin") return res.status(401).json({ error: "Unauthorized." });

    try {
        const session = jwt.verify(readCookie(req) || "", global.JWT_SECRET, {algorithms: ['HS256']});
        const user = await User.findOne({ accountId: session.accountId }).lean();
        if (!user || user.banned || !user.admin) throw new Error("not an admin");

        req.admin = { via: "user", accountId: user.accountId, username: user.username };
        next();
    } catch {
        res.status(401).json({ error: "Unauthorized." });
    }
}

// only the key, for things an admin account must not be able to do (making admins)
function requireKey(req, res, next) {
    if (!internalKey.check(req)) return res.status(401).json({ error: "This needs the API key." });

    req.admin = { via: "key" };
    next();
}

module.exports = { requireAdmin, requireKey, setSession, clearSession };
