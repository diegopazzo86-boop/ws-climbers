const http = require("http");
const WebSocket = require("ws");

const PORT = process.env.PORT || 8080;
const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("Climbers WebSocket Relay OK");
});

const wss = new WebSocket.Server({ server });
// roomCode -> { host: ws | null, guests: Map<seatIndex, ws> }
const rooms = new Map();

function safeSend(ws, data) {
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(data));
    }
}

function getSeats(room) {
    const seats = [];
    if (room.host && room.host.readyState === WebSocket.OPEN) {
        seats.push({ seatIndex: 0, name: "Host", isHuman: true, connected: true });
    }
    for (let s = 1; s <= 3; s++) {
        const g = room.guests.get(s);
        if (g && g.readyState === WebSocket.OPEN) {
            seats.push({ seatIndex: s, name: `Friend ${s}`, isHuman: true, connected: true });
        }
    }
    return seats;
}

function broadcastSeats(room) {
    const seats = getSeats(room);
    safeSend(room.host, { type: "relay_lobby_update", seats });
    for (const g of room.guests.values()) {
        safeSend(g, { type: "relay_lobby_update", seats });
    }
}

wss.on("connection", ws => {
    ws._meta = null;

    ws.on("message", raw => {
        let msg;
        try {
            msg = JSON.parse(String(raw));
        } catch (e) {
            return;
        }
        if (!msg || typeof msg.type !== "string") return;

        if (msg.type === "host_room") {
            const code = String(msg.roomCode || "").toUpperCase();
            if (!code) return;
            const room = { host: ws, guests: new Map() };
            rooms.set(code, room);
            ws._meta = { role: "host", code };
            safeSend(ws, { type: "relay_hosted", roomCode: code, seats: getSeats(room) });
            return;
        }

        if (msg.type === "join_room") {
            const code = String(msg.roomCode || "").toUpperCase();
            const room = rooms.get(code);
            if (!room || !room.host || room.host.readyState !== WebSocket.OPEN) {
                safeSend(ws, { type: "relay_error", message: `Room ${code} not found or host offline.` });
                return;
            }

            const totalConnected = 1 + room.guests.size;
            if (totalConnected >= 4) {
                safeSend(ws, { type: "relay_room_full" });
                return;
            }

            let seatIndex = -1;
            for (let s = 1; s <= 3; s++) {
                if (!room.guests.has(s)) {
                    seatIndex = s;
                    break;
                }
            }
            if (seatIndex === -1) {
                safeSend(ws, { type: "relay_room_full" });
                return;
            }

            room.guests.set(seatIndex, ws);
            ws._meta = { role: "guest", code, seatIndex };

            const seats = getSeats(room);
            safeSend(ws, { type: "relay_joined", roomCode: code, seatIndex, seats });
            safeSend(room.host, { type: "relay_guest_joined", seatIndex, seats });
            broadcastSeats(room);
            return;
        }

        // Forward messages between host and guests
        const meta = ws._meta;
        if (!meta) return;
        const room = rooms.get(meta.code);
        if (!room) return;

        if (meta.role === "host") {
            if (msg.targetSeat !== undefined && msg.targetSeat !== null) {
                const targetWs = room.guests.get(Number(msg.targetSeat));
                safeSend(targetWs, msg.payload);
            } else {
                for (const g of room.guests.values()) {
                    safeSend(g, msg.payload);
                }
            }
        } else if (meta.role === "guest") {
            safeSend(room.host, {
                fromSeat: meta.seatIndex,
                payload: msg.payload
            });
        }
    });

    ws.on("close", () => {
        const meta = ws._meta;
        if (!meta) return;
        const room = rooms.get(meta.code);
        if (!room) return;

        if (meta.role === "host") {
            for (const g of room.guests.values()) {
                safeSend(g, { type: "relay_host_left" });
                try { g.close(); } catch (e) {}
            }
            rooms.delete(meta.code);
        } else if (meta.role === "guest") {
            room.guests.delete(meta.seatIndex);
            safeSend(room.host, { type: "relay_guest_left", seatIndex: meta.seatIndex, seats: getSeats(room) });
            broadcastSeats(room);
        }
    });
});

server.listen(PORT, () => {
    console.log(`Climbers WebSocket relay listening on port ${PORT}`);
});