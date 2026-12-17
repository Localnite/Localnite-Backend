// Address and port settings from .env. Each one overrides Config/config.json and the CloudStorage files when set
const port = (name) => {
    const value = Number(process.env[name]);
    if (!process.env[name]) return undefined;
    if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error(`${name} in .env is not a port: ${process.env[name]}`);
    return value;
};

// A host name alone: no http://, port or path
const hostName = (name) => {
    const value = process.env[name];
    if (!value) return undefined;
    if (!/^[A-Za-z0-9.-]+$/.test(value)) throw new Error(`${name} in .env must be a host name only, without http://, port or path: ${value}`);
    return value;
};

const publicIp = () => process.env.PUBLIC_IP || undefined;
const domain = () => hostName("DOMAIN");
// The host of the XMPP / matchmaking websocket listener when it is not the backend's DOMAIN (e.g. its own subdomain behind a proxy)
const xmppDomain = () => hostName("XMPP_DOMAIN") || domain();
// The name in players' voice addresses. It doesn't have to resolve, but FortVoice's REALM must be the same
const realm = () => hostName("REALM") || "localnite.lan";
const xmppPort = () => port("XMPP_PORT") || 5594;

// Behind HTTPS (a TLS proxy in front of the XMPP / matchmaking websocket) clients must use wss:// instead of ws://.
// XMPP_PUBLIC_PORT is the port in those client addresses when it is not the one the server listens on (443 behind a proxy).
const secure = () => /^(1|true|yes|on)$/i.test(process.env.SECURE_WEBSOCKETS || "");
const wsScheme = () => secure() ? "wss" : "ws";
const xmppPublicPort = () => port("XMPP_PUBLIC_PORT") || xmppPort();

function withEnv(config) {
    const result = { ...config };

    if (port("BACKEND_PORT")) result.PORT = port("BACKEND_PORT");

    const [gameHost, gamePort] = String(config.gameServerIP || "127.0.0.1").split(":");
    if (publicIp() || port("GAMESERVER_PORT")) result.gameServerIP = `${publicIp() || gameHost}:${port("GAMESERVER_PORT") || gamePort || 7777}`;

    const [matchHost] = String(config.matchmakerIP || "127.0.0.1").split(":");
    if (xmppDomain() || publicIp() || port("XMPP_PORT") || port("XMPP_PUBLIC_PORT")) result.matchmakerIP = `${xmppDomain() || publicIp() || matchHost}:${xmppPublicPort()}`;

    return result;
}

// Swaps the host and port of a URL, keeping the rest. Parts left undefined stay as they are
function withHost(url, host, newPort) {
    const result = new URL(url);
    if (host) result.hostname = host;
    if (newPort) result.port = String(newPort);
    return result.toString();
}

const xmppAddr = (url) => {
    if (!xmppDomain() && !port("XMPP_PORT") && !port("XMPP_PUBLIC_PORT") && !secure()) return url;

    const result = new URL(url);
    result.protocol = `${wsScheme()}:`;
    if (xmppDomain()) result.hostname = xmppDomain();
    if (port("XMPP_PORT") || port("XMPP_PUBLIC_PORT")) result.port = String(xmppPublicPort());
    return result.toString().replace(/\/$/, "");
};

// The hotfix settings that hold an address, by file, section and key
const HOTFIXES = {
    "defaultengine.ini": Object.fromEntries(["OnlineSubsystemMcp.Xmpp", "OnlineSubsystemMcp.Xmpp Prod"].map(section => [section, {
        ServerAddr: xmppAddr,
        ServerPort: (value) => port("XMPP_PUBLIC_PORT") || port("XMPP_PORT") || value,
        bUseSSL: (value) => secure() ? "true" : value
    }])),
    "defaultgame.ini": {
        "/Script/FortniteGame.FortGlobals": {
            AccountLinkingUIURL: (url) => domain() ? withHost(url, domain()) : url
        },
        "Vivox": {
            ServerUrl: (url) => process.env.VOICE_URL || (domain() || port("VOICE_PORT") ? withHost(url, domain(), port("VOICE_PORT")) : url),
            Domain: (value) => process.env.REALM ? realm() : value
        }
    }
};

// A CloudStorage file with its addresses replaced by the ones from .env. The file on disk isn't changed
function hotfix(name, text) {
    const sections = HOTFIXES[name.toLowerCase()];
    if (!sections) return text;

    let keys;
    return text.split("\n").map(line => {
        const section = /^\[(.+)\]\s*$/.exec(line);
        if (section) keys = sections[section[1]];

        const setting = keys && /^(\w+)=("?)([^"\r]*)\2/.exec(line);
        if (!setting || !Object.hasOwn(keys, setting[1])) return line;

        const [, key, quote, value] = setting;
        const next = String(keys[key](value));
        // Unchanged lines are kept whole, comments included
        return next === value ? line : `${key}=${quote}${next}${quote}${line.endsWith("\r") ? "\r" : ""}`;
    }).join("\n");
}

module.exports = { withEnv, withHost, hotfix, publicIp, domain, realm, xmppPort, xmppDomain, secure, wsScheme };
