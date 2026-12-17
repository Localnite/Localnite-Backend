const functions = require("../functions.js");

// One MCP command on one account. The operations change profiles through this object, so the change list, the revisions
// and the response are the same for every operation (the BR routes repeat that code in each route).
//
// A command can touch several profiles (claiming a quest reward adds items to campaign AND theater0). The profile named in the
// request is the main one; the others are answered as multiUpdate.

class StwError extends Error {
    constructor(code, message, numericCode = 16035, status = 400, vars = []) {
        super(message);
        this.code = code;
        this.numericCode = numericCode;
        this.status = status;
        this.vars = vars;
    }
}

const STACKED = new Set(["AccountResource", "Ingredient", "Ammo", "Token", "ConsumableAccountItem", "Currency", "CardPack", "Stat", "ConversionControl"]);

class Session {
    constructor(profiles, mainId, req) {
        this.profiles = profiles;
        this.mainId = mainId;
        this.req = req;
        this.body = req.body || {};
        this.query = req.query || {};
        this.notifications = [];
        this.touched = new Map();      // profileId -> { base: revision before the command, changes: [] }
    }

    // The profile (plain object of the account document); it is part of the response from the moment it is asked for.
    profile(id = this.mainId) {
        const profile = this.profiles.profiles[id];
        if (!profile) throw new StwError("errors.com.epicgames.modules.profiles.operation_forbidden", `Unable to find template configuration for profile ${id}`, 12813, 403, [id]);

        if (!this.touched.has(id)) this.touched.set(id, { base: profile.rvn || 0, changes: [], dirty: false });
        if (!profile.items) profile.items = {};
        if (!profile.stats) profile.stats = { attributes: {} };
        return profile;
    }

    get main() { return this.profile(this.mainId); }

    change(id, change) {
        this.profile(id);
        const entry = this.touched.get(id);
        entry.changes.push(change);
        entry.dirty = true;
    }

    item(id, itemId) {
        const item = this.profile(id).items[itemId];
        if (!item) throw new StwError("errors.com.epicgames.fortnite.id_invalid", `Item (id='${itemId}') not found`, 16027, 400, [itemId]);
        return item;
    }

    find(id, templateId) {
        const wanted = templateId.toLowerCase();
        const items = this.profile(id).items;
        return Object.keys(items).find(key => items[key].templateId.toLowerCase() == wanted);
    }

    addItem(id, templateId, attributes = {}, quantity = 1, itemId = functions.MakeID()) {
        const item = { templateId, attributes: { max_level_bonus: 0, level: 1, item_seen: false, xp: 0, favorite: false, ...attributes }, quantity };
        this.profile(id).items[itemId] = item;
        this.change(id, { changeType: "itemAdded", itemId, item });
        return itemId;
    }

    removeItem(id, itemId) {
        delete this.profile(id).items[itemId];
        this.change(id, { changeType: "itemRemoved", itemId });
    }

    attr(id, itemId, name, value) {
        this.item(id, itemId).attributes[name] = value;
        this.change(id, { changeType: "itemAttrChanged", itemId, attributeName: name, attributeValue: value });
    }

    quantity(id, itemId, quantity) {
        this.item(id, itemId).quantity = quantity;
        this.change(id, { changeType: "itemQuantityChanged", itemId, quantity });
    }

    stat(id, name, value) {
        this.profile(id).stats.attributes[name] = value;
        this.change(id, { changeType: "statModified", name, value });
    }

    // Gives `quantity` of a template: stackable types are added to the stack that exists, everything else is a new item.
    // Returns { itemId, itemType, quantity, profile } for the notification of the reward.
    grant(id, templateId, quantity = 1, attributes = {}) {
        const type = templateId.split(":")[0];

        if (STACKED.has(type)) {
            const itemId = this.find(id, templateId);

            if (itemId) {
                this.quantity(id, itemId, this.profile(id).items[itemId].quantity + quantity);
                return { itemType: templateId, itemGuid: itemId, itemProfile: id, quantity };
            }
        }

        const itemId = this.addItem(id, templateId, attributes, quantity);
        return { itemType: templateId, itemGuid: itemId, itemProfile: id, quantity };
    }

    notify(notification) {
        this.notifications.push(notification);
    }

    // The profile updates to save (only the ones that changed) and the answer for the client.
    finish() {
        const memory = functions.GetVersionInfo(this.req);
        const updates = {};
        const multiUpdate = [];
        const now = new Date().toISOString();
        let response = null;

        for (const [id, entry] of this.touched) {
            const profile = this.profiles.profiles[id];

            if (entry.dirty) {
                profile.rvn = (profile.rvn || 0) + 1;
                profile.commandRevision = (profile.commandRevision || 0) + 1;
                profile.updated = now;
                updates[`profiles.${id}`] = profile;
            }

            if (id == this.mainId) {
                // a client that is behind gets the whole profile
                const queryRevision = this.query.rvn === undefined ? -1 : Number(this.query.rvn);
                const check = memory.build >= 12.20 ? (profile.commandRevision - (entry.dirty ? 1 : 0)) : entry.base;
                const changes = queryRevision != check ? [{ changeType: "fullProfileUpdate", profile }] : entry.changes;

                response = {
                    profileRevision: profile.rvn || 0,
                    profileId: id,
                    profileChangesBaseRevision: entry.base,
                    profileChanges: changes,
                    profileCommandRevision: profile.commandRevision || 0,
                    serverTime: now,
                    responseVersion: 1
                };
            } else {
                multiUpdate.push({
                    profileRevision: profile.rvn || 0,
                    profileId: id,
                    profileChangesBaseRevision: entry.base,
                    profileChanges: entry.changes,
                    profileCommandRevision: profile.commandRevision || 0
                });
            }
        }

        if (this.notifications.length > 0) response.notifications = this.notifications;
        if (multiUpdate.length > 0) response.multiUpdate = multiUpdate;

        return { updates, response };
    }
}

module.exports = { Session, StwError };
