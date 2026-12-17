const Profile = require("../model/profiles.js");
const log = require("./log.js");

// Save the World is unlocked for everybody: these tokens are what the client checks for the access.
// New accounts get them from Config/DefaultProfiles, this adds them to the accounts that were made before.
const tokens = {
    "Campaign": "Token:campaignaccess",
    "CampaignFoundersPack1": "Token:founderspack_1"
};

async function grantAll() {
    let granted = 0;

    for await (const profiles of Profile.find()) {
        const updates = {};

        for (const profileId of ["common_core", "profile0"]) {
            const profile = profiles.profiles[profileId];
            if (!profile || !profile.items) continue;

            let changed = false;

            for (const name in tokens) {
                const templateId = tokens[name];
                if (Object.values(profile.items).some(item => item.templateId.toLowerCase() == templateId.toLowerCase())) continue;

                profile.items[name] = {
                    templateId: templateId,
                    attributes: { max_level_bonus: 0, level: 1, item_seen: true, xp: 0, favorite: false },
                    quantity: 1
                };
                changed = true;
            }

            if (!changed) continue;

            profile.rvn += 1;
            profile.commandRevision += 1;
            profile.updated = new Date().toISOString();

            updates[`profiles.${profileId}`] = profile;
        }

        if (Object.keys(updates).length == 0) continue;

        await profiles.updateOne({ $set: updates });
        granted++;
    }

    if (granted > 0) log.backend(`Unlocked Save the World for ${granted} existing account(s).`);
}

module.exports = {
    grantAll
};
