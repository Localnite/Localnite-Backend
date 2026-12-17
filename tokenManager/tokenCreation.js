const functions = require("../structs/functions.js");
const jwt = require("jsonwebtoken");

// Real Epic tokens carry a key id ("kid") in the JWT header. The Android 7.30 client checks for it when it re-logs in after the app was
// backgrounded and logs itself out with "Token is missing key ID value" (invalid_token) if it is absent. The server never reads it (it only jwt.decode()s).
const KEY_ID = "lawin-1";

function createClient(clientId, grant_type, ip, expiresIn) {
    let clientToken = jwt.sign({
        "p": Buffer.from(functions.MakeID()).toString("base64"),
        "clsvc": "fortnite",
        "t": "s",
        "mver": false,
        "clid": clientId,
        "ic": true,
        "am": grant_type,
        "jti": functions.MakeID().replace(/-/ig, ""),
        "creation_date": new Date(),
        "hours_expire": expiresIn
    }, global.JWT_SECRET, { expiresIn: `${expiresIn}h`, keyid: KEY_ID });

    global.clientTokens.push({ ip: ip, token: `eg1~${clientToken}` });

    return clientToken;
}

function createAccess(user, clientId, grant_type, deviceId, expiresIn) {
    let accessToken = jwt.sign({
        "app": "fortnite",
        "sub": user.accountId,
        "dvid": deviceId,
        "mver": false,
        "clid": clientId,
        "dn": user.username,
        "am": grant_type,
        "p": Buffer.from(functions.MakeID()).toString("base64"),
        "iai": user.accountId,
        "sec": 1,
        "clsvc": "fortnite",
        "t": "s",
        "ic": true,
        "jti": functions.MakeID().replace(/-/ig, ""),
        "creation_date": new Date(),
        "hours_expire": expiresIn
    }, global.JWT_SECRET, { expiresIn: `${expiresIn}h`, keyid: KEY_ID });

    global.accessTokens.push({ accountId: user.accountId, token: `eg1~${accessToken}` });

    return accessToken;
}

function createRefresh(user, clientId, grant_type, deviceId, expiresIn) {
    let refreshToken = jwt.sign({
        "sub": user.accountId,
        "dvid": deviceId,
        "t": "r",
        "clid": clientId,
        "am": grant_type,
        "jti": functions.MakeID().replace(/-/ig, ""),
        "creation_date": new Date(),
        "hours_expire": expiresIn
    }, global.JWT_SECRET, { expiresIn: `${expiresIn}h`, keyid: KEY_ID });

    // clientId is stored with the token so a login, refresh or kill on one platform only touches that platform's refresh token (DropRefreshTokens in routes/auth.js)
    global.refreshTokens.push({ accountId: user.accountId, clientId: clientId, token: `eg1~${refreshToken}` });

    return refreshToken;
}

module.exports = {
    createClient,
    createAccess,
    createRefresh
}