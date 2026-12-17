const functions = require("../structs/functions.js");
const log = require("../structs/log.js");
const manager = require("./matchmanager.js");

module.exports = async (ws, req) => {
    // create hashes
    const ticketId = functions.MakeID().replace(/-/ig, "");
    const matchId = functions.MakeID().replace(/-/ig, "");
    const sessionId = functions.MakeID().replace(/-/ig, "");

    let closed = false;
    let pending = null;
    let keepAlive = null;

    ws.on("close", () => {
        closed = true;

        if (pending) pending.cancel();
        if (keepAlive) clearInterval(keepAlive);
    });

    Connecting();
    await functions.sleep(800);
    if (closed) return;
    Waiting();
    await functions.sleep(1000);
    if (closed) return;
    Queued(0);

    if (!manager.isEnabled()) {
        // no automatic matches: the server is started by hand, nothing to wait for
        await functions.sleep(4000);
        if (closed) return;
        SessionAssignment();
        await functions.sleep(2000);
        if (closed) return;
        Join();
        return;
    }

    // Wait for a server that takes players; the backend starts one if none is running. The bus
    // can start during the handshake, so re-check after SessionAssignment and re-queue instead
    // of sending the player into a match that is already underway.
    let match = null;
    let attempts = 0;

    while (!match && !closed && attempts < 5) {
        attempts++;
        const waitStart = Date.now();
        pending = manager.request(manager.ticketForRequest(req));

        keepAlive = setInterval(() => {
            if (!closed) Queued(Math.round((Date.now() - waitStart) / 1000));
        }, 5000);

        let candidate;

        try {
            candidate = await pending.promise;
        } catch (err) {
            clearInterval(keepAlive);
            keepAlive = null;
            pending = null;

            if (!closed) {
                log.error(`Matchmaker: no match for the player (${err.message})`);

                try {
                    ws.close(1011, err.message);
                } catch {}
            }

            return;
        }

        clearInterval(keepAlive);
        keepAlive = null;
        pending = null;

        if (closed) return;

        manager.registerSession(sessionId, candidate);
        SessionAssignment();
        await functions.sleep(2000);
        if (closed) return;

        if (manager.isSessionJoinable(sessionId)) {
            match = candidate;
            break;
        }

        log.backend(`Matchmaker: match ${candidate.id} started during the handshake; re-queueing player`);
        manager.unregisterSession(sessionId);
        Queued(0);
    }

    if (closed) return;

    if (!match) {
        try {
            ws.close(1011, "No joinable match available");
        } catch {}
        return;
    }

    log.backend(`Matchmaker: sending a player to server ${match.id} (${match.key})`);
    Join();

    function send(message) {
        if (ws.readyState === 1) ws.send(JSON.stringify(message));
    }

    function Connecting() {
        send({
            "payload": {
                "state": "Connecting"
            },
            "name": "StatusUpdate"
        });
    }

    function Waiting() {
        send({
            "payload": {
                "totalPlayers": 1,
                "connectedPlayers": 1,
                "state": "Waiting"
            },
            "name": "StatusUpdate"
        });
    }

    function Queued(waitedSeconds) {
        send({
            "payload": {
                "ticketId": ticketId,
                "queuedPlayers": 0,
                "estimatedWaitSec": Math.max(0, 45 - waitedSeconds),
                "status": {},
                "state": "Queued"
            },
            "name": "StatusUpdate"
        });
    }

    function SessionAssignment() {
        send({
            "payload": {
                "matchId": matchId,
                "state": "SessionAssignment"
            },
            "name": "StatusUpdate"
        });
    }

    function Join() {
        send({
            "payload": {
                "matchId": matchId,
                "sessionId": sessionId,
                "joinDelaySec": 1
            },
            "name": "Play"
        });

        // old clients (1.x) only start joining once the server closes the socket; newer ones close it themselves
        setTimeout(() => {
            try {
                if (ws.readyState === 1) ws.close(1000);
            } catch {}
        }, 250);
    }
}
