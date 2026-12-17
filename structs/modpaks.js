const fs = require("fs");
const path = require("path");
const log = require("./log.js");

// Finds the modded cosmetics in the installed mod paks: every asset in a cosmetics folder with "_Mod_" in its name (in any case). Both
// underscores have to be there, so a name that merely contains "Mod" does not count. The paks are read from the builds in the config
// (matchmaking.ServerBuildPaths). The game's own paks (pakchunk*) are skipped, and only the list of files in a pak is read.

const modName = /_mod_/i;
const rescanMs = 15 * 1000; // how long a scan is used before the folders are looked at again
const maxIndexSize = 64 * 1024 * 1024;

// folder below Athena/Items/Cosmetics -> item type (from the 7.30 asset registry)
const types = {
    Backpacks: "AthenaBackpack",
    Characters: "AthenaCharacter",
    Contrails: "AthenaSkyDiveContrail",
    Dances: "AthenaDance",
    Gliders: "AthenaGlider",
    ItemWraps: "AthenaItemWrap",
    LoadingScreens: "AthenaLoadingScreen",
    MusicPacks: "AthenaMusicPack",
    PetCarriers: "AthenaBackpack",
    Pickaxes: "AthenaPickaxe",
    Sprays: "AthenaDance",
    Toys: "AthenaDance"
};

// ".../Cosmetics/LoadingScreens/LSID_Mod_Sunset.uasset" -> "AthenaLoadingScreen:lsid_mod_sunset", null for anything else
function toTemplateId(file) {
    const match = /Athena\/Items\/Cosmetics\/([^/]+)\/(?:[^/]+\/)*([^/]+)\.uasset$/i.exec(file);
    if (!match || !types[match[1]] || !modName.test(match[2])) return null;

    return `${types[match[1]]}:${match[2].toLowerCase()}`;
}

// the files in an unencrypted pak (version 7): { name, offset, size, compression }, throws when it is something else (or still being copied)
function pakEntries(file) {
    const fd = fs.openSync(file, "r");

    try {
        const read = (position, length) => {
            const buffer = Buffer.alloc(length);
            if (fs.readSync(fd, buffer, 0, length, position) != length) throw new Error("unexpected end of file");
            return buffer;
        };

        // footer: key guid (16), encrypted index (1), magic (4), version (4), index offset (8), index size (8), sha1 (20)
        const size = fs.fstatSync(fd).size;
        if (size < 61) throw new Error("not a complete pak");

        const footer = read(size - 61, 61);
        if (footer.readUInt32LE(17) != 0x5A6F12E1 || footer.readUInt32LE(21) != 7) throw new Error("not a complete version 7 pak");
        if (footer[16]) throw new Error("the pak is encrypted");

        const indexOffset = Number(footer.readBigInt64LE(25)), indexSize = Number(footer.readBigInt64LE(33));
        if (indexOffset < 0 || indexSize < 0 || indexSize > maxIndexSize || indexOffset + indexSize > size) throw new Error("bad index");

        const index = read(indexOffset, indexSize);
        let pos = 0;

        const int = () => { pos += 4; return index.readInt32LE(pos - 4); };
        const string = () => {
            const length = int(), bytes = length < 0 ? -length * 2 : length, end = pos + bytes;
            if (end > index.length) throw new Error("bad index");

            const text = length < 0 ? index.toString("utf16le", pos, Math.max(pos, end - 2)) : index.toString("latin1", pos, Math.max(pos, end - 1));
            pos = end;
            return text;
        };

        const mount = string().replace("../../../", "");
        const files = [];

        for (let left = int(); left > 0; left--) {
            const name = mount + string();
            if (pos + 28 > index.length) throw new Error("bad index");
            const offset = Number(index.readBigInt64LE(pos)), entrySize = Number(index.readBigInt64LE(pos + 8));
            pos += 24; // offset, size, uncompressed size
            const compression = int();
            pos += 20; // sha1
            if (compression) {
                const blocks = int(); // not "pos += int() * 16": that would use the pos from before int() moved it
                pos += blocks * 16;
            }
            pos += 5; // encrypted, block size
            files.push({ name, offset, size: entrySize, compression });
        }

        return files;
    } finally {
        fs.closeSync(fd);
    }
}

// the names of all files in an unencrypted pak (version 7)
function listPak(file) {
    return pakEntries(file).map(entry => entry.name);
}

// the contents of a small uncompressed file in a pak. The data follows a copy of its index entry, which is 53 bytes
// long for an uncompressed file (offset, size, uncompressed size, compression, sha1, encrypted, block size)
const entryHeaderSize = 53;
const maxRulesSize = 64 * 1024;

function readPakFile(file, entry) {
    if (entry.compression) throw new Error(`${entry.name} is compressed`);
    if (entry.size < 0 || entry.size > maxRulesSize) throw new Error(`${entry.name} is too large`);

    const fd = fs.openSync(file, "r");

    try {
        const buffer = Buffer.alloc(entry.size);
        if (fs.readSync(fd, buffer, 0, entry.size, entry.offset + entryHeaderSize) != entry.size) throw new Error("unexpected end of file");
        return buffer;
    } finally {
        fs.closeSync(fd);
    }
}

// Playlists made with FortToolkit: their asset is in Athena/Playlists, and FortToolkit/Playlists/<name>.json in the same pak
// says how to show it and start a server for it. Returns the rules, or null when the file is not usable.
const playlistRulesFile = /^FortToolkit\/Playlists\/(Playlist_Mod_[A-Za-z0-9]+)\.json$/;

function toPlaylistRules(name, text) {
    const match = playlistRulesFile.exec(name);
    if (!match) return null;

    const data = JSON.parse(text);
    const playlist = `/Game/Athena/Playlists/${match[1]}.${match[1]}`;
    if (data.name != match[1] || data.playlist != playlist) throw new Error(`${name} does not describe ${match[1]}`);

    const number = (value, min, max, fallback) => Number.isInteger(value) && value >= min && value <= max ? value : fallback;

    // a development playlist (FortToolkit) is for testing mods on the spawn island: never a bus, never bots, whatever else the file says
    const development = data.development === true;

    return {
        name: match[1],
        playlist,
        displayName: typeof data.displayName == "string" ? data.displayName : match[1],
        description: typeof data.description == "string" ? data.description : "",
        teamSize: number(data.teamSize, 1, 100, 1),
        maxPlayers: number(data.maxPlayers, 1, 100, 100),
        startBus: data.startBus !== false && !development,
        bots: data.bots !== false && !development,
        development
    };
}

// what is in a set of paks folders. complete = false when something could not be read, so "not found" does not mean "not installed"
const pakCache = new Map(); // file -> { stamp, templateIds, playlists, error }

function scanFolders(folders) {
    const templateIds = new Set();
    const playlists = new Map(); // name -> rules
    let complete = folders.length > 0;

    for (const folder of folders) {
        let names;

        try {
            names = fs.readdirSync(folder).filter(name => /\.pak$/i.test(name) && !/^pakchunk/i.test(name));
        } catch {
            complete = false; // for example a drive that is not mounted
            continue;
        }

        for (const name of names) {
            const file = path.join(folder, name);
            let entry = pakCache.get(file);

            try {
                const { mtimeMs, size } = fs.statSync(file);
                const stamp = `${mtimeMs}:${size}`;

                // a pak that could not be read is tried again every time (it may have been in the middle of a copy), but only reported once
                if (!entry || entry.stamp != stamp || entry.error) {
                    const reported = entry && entry.stamp == stamp;
                    entry = { stamp, templateIds: [], playlists: [], error: null };
                    pakCache.set(file, entry);

                    try {
                        const files = pakEntries(file);
                        entry.templateIds = files.map(item => toTemplateId(item.name)).filter(Boolean);
                        if (entry.templateIds.length) log.backend(`Modded cosmetics in ${name}: ${entry.templateIds.join(", ")}`);

                        for (const item of files.filter(item => playlistRulesFile.test(item.name))) {
                            try {
                                entry.playlists.push(toPlaylistRules(item.name, readPakFile(file, item).toString("utf8")));
                            } catch (err) {
                                log.error(`Could not read the playlist ${item.name} in ${file}: ${err.message}`);
                            }
                        }
                        if (entry.playlists.length) log.backend(`Modded playlists in ${name}: ${entry.playlists.map(rules => rules.name).join(", ")}`);
                    } catch (err) {
                        entry.error = err;
                        if (!reported) log.error(`Could not look for modded cosmetics in ${file}: ${err.message}`);
                    }
                }
            } catch {
                complete = false; // removed between listing the folder and reading it
                continue;
            }

            if (entry.error) complete = false;
            entry.templateIds.forEach(id => templateIds.add(id));
            entry.playlists.forEach(rules => playlists.set(rules.name.toLowerCase(), rules));
        }
    }

    return { templateIds: [...templateIds], playlists: [...playlists.values()], complete };
}

function paksFolders() {
    const builds = (require("../Config/config.json").matchmaking || {}).ServerBuildPaths || {};

    return Object.entries(builds)
        .filter(([key, build]) => !key.startsWith("/") && typeof build == "string" && build)
        .map(([, build]) => path.join(build, "FortniteGame", "Content", "Paks"));
}

let last = null;

function scan() {
    if (!last || Date.now() - last.time >= rescanMs) last = { time: Date.now(), result: scanFolders(paksFolders()) };

    return last.result;
}

// the rules of a modded playlist, by its name in any case (the matchmaker gets it in lower case), or null
function findPlaylist(name) {
    if (typeof name != "string") return null;

    return scan().playlists.find(rules => rules.name.toLowerCase() == name.toLowerCase()) || null;
}

module.exports = { scan, scanFolders, listPak, pakEntries, readPakFile, toTemplateId, toPlaylistRules, findPlaylist };
