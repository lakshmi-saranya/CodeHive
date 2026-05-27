const WebSocket = require("ws");
const { v4: uuidv4 } = require("uuid");
const db = require("./db");
const { verifyToken } = require("./auth");

// roomId -> { clients: Map<ws, {userId, username, color, fileId}> }
const rooms = new Map();

function setupWebSocket(server) {
  const wss = new WebSocket.Server({ server, path: "/ws" });

  wss.on("connection", (ws, req) => {
    const url = new URL(req.url, "http://localhost");
    const token = url.searchParams.get("token");
    const roomId = url.searchParams.get("roomId");

    if (!token || !roomId) return ws.close(4001, "Missing params");
    const payload = verifyToken(token);
    if (!payload) return ws.close(4001, "Invalid token");

    const user = db.prepare("SELECT id, username, avatar_color FROM users WHERE id = ?").get(payload.userId);
    if (!user) return ws.close(4001, "User not found");

    const isMember = db.prepare("SELECT * FROM room_members WHERE room_id = ? AND user_id = ?").get(roomId, user.id);
    if (!isMember) return ws.close(4003, "Not a member");

    if (!rooms.has(roomId)) rooms.set(roomId, { clients: new Map() });
    const room = rooms.get(roomId);
    room.clients.set(ws, { userId: user.id, username: user.username, color: user.avatar_color, fileId: null });

    // send current presence to new joiner
    ws.send(JSON.stringify({ type: "presence", users: getPresence(room) }));

    // tell everyone else someone joined
    broadcast(room, ws, { type: "presence", users: getPresence(room) });

    ws.on("message", (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      const client = room.clients.get(ws);

      switch (msg.type) {

        case "file_open":
          client.fileId = msg.fileId;
          broadcast(room, ws, { type: "presence", users: getPresence(room) });
          break;

        case "code_update":
          // persist debounced to DB
          db.prepare("UPDATE files SET content = ?, updated_at = datetime('now') WHERE id = ? AND room_id = ?")
            .run(msg.content, msg.fileId, roomId);
          broadcast(room, ws, {
            type: "code_update",
            fileId: msg.fileId,
            content: msg.content,
            userId: user.id
          });
          break;

        case "cursor":
          broadcast(room, ws, {
            type: "cursor",
            userId: user.id,
            username: user.username,
            color: user.avatar_color,
            fileId: msg.fileId,
            line: msg.line,
            column: msg.column
          });
          break;

        case "file_created":
          broadcastAll(room, { type: "file_created", file: msg.file });
          break;

        case "file_deleted":
          broadcastAll(room, { type: "file_deleted", fileId: msg.fileId });
          break;

        case "folder_created":
          broadcastAll(room, { type: "folder_created", folder: msg.folder });
          break;

        case "folder_deleted":
          broadcastAll(room, { type: "folder_deleted", folderId: msg.folderId });
          break;

        case "chat":
          if (!msg.content?.trim()) break;
          const id = uuidv4();
          const created_at = new Date().toISOString();
          db.prepare("INSERT INTO comments (id, room_id, user_id, username, content) VALUES (?, ?, ?, ?, ?)").run(id, roomId, user.id, user.username, msg.content.trim());
          broadcastAll(room, { type: "chat", id, userId: user.id, username: user.username, color: user.avatar_color, content: msg.content.trim(), created_at });
          break;
      }
    });

    ws.on("close", () => {
      room.clients.delete(ws);
      broadcastAll(room, { type: "presence", users: getPresence(room) });
      if (room.clients.size === 0) rooms.delete(roomId);
    });

    ws.on("error", (e) => console.error("ws error:", e.message));
  });
}

function broadcast(room, sender, msg) {
  const d = JSON.stringify(msg);
  room.clients.forEach((_, c) => { if (c !== sender && c.readyState === WebSocket.OPEN) c.send(d); });
}

function broadcastAll(room, msg) {
  const d = JSON.stringify(msg);
  room.clients.forEach((_, c) => { if (c.readyState === WebSocket.OPEN) c.send(d); });
}

function getPresence(room) {
  return Array.from(room.clients.values()).map(({ userId, username, color, fileId }) => ({ userId, username, color, fileId }));
}

module.exports = { setupWebSocket };
