const error = require("../error.js");
const { Session, StwError } = require("./session.js");
const ops = require("./ops.js");
const profiles = require("./profiles.js");
const world = require("./world.js");

// Is this a Save the World command? (the BR commands of the same profile ids keep their own routes)
function handles(profileId, operation) {
    return profiles.STW_PROFILES.includes(profileId) && Object.prototype.hasOwnProperty.call(ops, operation);
}

async function run(account, profileId, operation, req, res) {
    const session = new Session(account, profileId, req);

    try {
        session.profile(profileId);
        await ops[operation](session, req.body || {});
    } catch (err) {
        if (!(err instanceof StwError)) throw err;
        return error.createError(err.code, err.message, err.vars, err.numericCode, undefined, err.status, res);
    }

    const { updates, response } = session.finish();
    if (Object.keys(updates).length > 0) await account.updateOne({ $set: updates });

    res.json(response);
}

module.exports = {
    handles,
    run,
    ensureProfiles: profiles.ensureAll,
    overlayProfiles: profiles.overlay,
    getWorld: world.getWorld
};
