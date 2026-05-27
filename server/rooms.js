const express = require("express");
const { v4: uuidv4 } = require("uuid");
const db = require("./db");
const { requireAuth } = require("./auth");

const router = express.Router();

// list my rooms
router.get("/", requireAuth, (req, res) => {
  const rooms = db.prepare(`
    SELECT r.id, r.name, r.created_at, u.username as owner_name,
      (SELECT COUNT(*) FROM room_members WHERE room_id = r.id) as member_count
    FROM rooms r
    JOIN room_members rm ON rm.room_id = r.id
    JOIN users u ON u.id = r.owner_id
    WHERE rm.user_id = ?
    ORDER BY r.created_at DESC
  `).all(req.user.id);
  res.json(rooms);
});

// create room
router.post("/", requireAuth, (req, res) => {
  const { name } = req.body;
  if (!name) return res.status(400).json({ error: "Name required" });
  const id = uuidv4();
  db.prepare("INSERT INTO rooms (id, name, owner_id) VALUES (?, ?, ?)").run(id, name, req.user.id);
  db.prepare("INSERT INTO room_members (room_id, user_id, role) VALUES (?, ?, 'owner')").run(id, req.user.id);
  res.status(201).json({ id, name, owner_id: req.user.id });
});

// join room
router.post("/join", requireAuth, (req, res) => {
  const { room_id } = req.body;
  const room = db.prepare("SELECT * FROM rooms WHERE id = ?").get(room_id);
  if (!room) return res.status(404).json({ error: "Room not found" });
  const existing = db.prepare("SELECT * FROM room_members WHERE room_id = ? AND user_id = ?").get(room_id, req.user.id);
  if (!existing) db.prepare("INSERT INTO room_members (room_id, user_id) VALUES (?, ?)").run(room_id, req.user.id);
  res.json({ room });
});

// get room with members + file tree
router.get("/:id", requireAuth, (req, res) => {
  const room = db.prepare("SELECT r.*, u.username as owner_name FROM rooms r JOIN users u ON u.id = r.owner_id WHERE r.id = ?").get(req.params.id);
  if (!room) return res.status(404).json({ error: "Not found" });
  const isMember = db.prepare("SELECT * FROM room_members WHERE room_id = ? AND user_id = ?").get(req.params.id, req.user.id);
  if (!isMember) return res.status(403).json({ error: "Not a member" });
  const members = db.prepare("SELECT u.id, u.username, u.avatar_color, rm.role FROM room_members rm JOIN users u ON u.id = rm.user_id WHERE rm.room_id = ?").all(req.params.id);
  const files = db.prepare("SELECT id, name, path, language, updated_at FROM files WHERE room_id = ? ORDER BY path").all(req.params.id);
  const folders = db.prepare("SELECT id, name, path FROM folders WHERE room_id = ? ORDER BY path").all(req.params.id);
  res.json({ ...room, members, files, folders });
});

// create file
router.post("/:id/files", requireAuth, (req, res) => {
  const { name, path, language = "javascript" } = req.body;
  if (!name || !path) return res.status(400).json({ error: "name and path required" });
  const isMember = db.prepare("SELECT * FROM room_members WHERE room_id = ? AND user_id = ?").get(req.params.id, req.user.id);
  if (!isMember) return res.status(403).json({ error: "Not a member" });
  const existing = db.prepare("SELECT id FROM files WHERE room_id = ? AND path = ?").get(req.params.id, path);
  if (existing) return res.status(409).json({ error: "File already exists" });
  const id = uuidv4();
  db.prepare("INSERT INTO files (id, room_id, name, path, language, created_by) VALUES (?, ?, ?, ?, ?, ?)").run(id, req.params.id, name, path, language, req.user.id);
  res.status(201).json({ id, name, path, language, content: "" });
});

// get file content
router.get("/:id/files/:fileId", requireAuth, (req, res) => {
  const isMember = db.prepare("SELECT * FROM room_members WHERE room_id = ? AND user_id = ?").get(req.params.id, req.user.id);
  if (!isMember) return res.status(403).json({ error: "Not a member" });
  const file = db.prepare("SELECT * FROM files WHERE id = ? AND room_id = ?").get(req.params.fileId, req.params.id);
  if (!file) return res.status(404).json({ error: "File not found" });
  res.json(file);
});

// save file content (autosave)
router.patch("/:id/files/:fileId", requireAuth, (req, res) => {
  const { content } = req.body;
  const isMember = db.prepare("SELECT * FROM room_members WHERE room_id = ? AND user_id = ?").get(req.params.id, req.user.id);
  if (!isMember) return res.status(403).json({ error: "Not a member" });
  db.prepare("UPDATE files SET content = ?, updated_at = datetime('now') WHERE id = ? AND room_id = ?").run(content, req.params.fileId, req.params.id);
  res.json({ ok: true });
});

// delete file
router.delete("/:id/files/:fileId", requireAuth, (req, res) => {
  const isMember = db.prepare("SELECT * FROM room_members WHERE room_id = ? AND user_id = ?").get(req.params.id, req.user.id);
  if (!isMember) return res.status(403).json({ error: "Not a member" });
  db.prepare("DELETE FROM files WHERE id = ? AND room_id = ?").run(req.params.fileId, req.params.id);
  res.json({ ok: true });
});

// create folder
router.post("/:id/folders", requireAuth, (req, res) => {
  const { name, path } = req.body;
  if (!name || !path) return res.status(400).json({ error: "name and path required" });
  const isMember = db.prepare("SELECT * FROM room_members WHERE room_id = ? AND user_id = ?").get(req.params.id, req.user.id);
  if (!isMember) return res.status(403).json({ error: "Not a member" });
  const id = uuidv4();
  try {
    db.prepare("INSERT INTO folders (id, room_id, name, path, created_by) VALUES (?, ?, ?, ?, ?)").run(id, req.params.id, name, path, req.user.id);
    res.status(201).json({ id, name, path });
  } catch {
    res.status(409).json({ error: "Folder already exists" });
  }
});

// delete folder
router.delete("/:id/folders/:folderId", requireAuth, (req, res) => {
  db.prepare("DELETE FROM folders WHERE id = ? AND room_id = ?").run(req.params.folderId, req.params.id);
  res.json({ ok: true });
});

// get chat
router.get("/:id/chat", requireAuth, (req, res) => {
  const isMember = db.prepare("SELECT * FROM room_members WHERE room_id = ? AND user_id = ?").get(req.params.id, req.user.id);
  if (!isMember) return res.status(403).json({ error: "Not a member" });
  const messages = db.prepare("SELECT * FROM comments WHERE room_id = ? ORDER BY created_at ASC LIMIT 100").all(req.params.id);
  res.json(messages);
});

// save snapshot
router.post("/:id/snapshots", requireAuth, (req, res) => {
  const { file_id, content, message } = req.body;
  const id = uuidv4();
  db.prepare("INSERT INTO snapshots (id, file_id, room_id, content, saved_by, message) VALUES (?, ?, ?, ?, ?, ?)").run(id, file_id, req.params.id, content, req.user.id, message || null);
  res.status(201).json({ id });
});

// list snapshots for a file
router.get("/:id/snapshots/:fileId", requireAuth, (req, res) => {
  const snaps = db.prepare("SELECT s.id, s.message, s.created_at, u.username as saved_by FROM snapshots s JOIN users u ON u.id = s.saved_by WHERE s.file_id = ? ORDER BY s.created_at DESC LIMIT 20").all(req.params.fileId);
  res.json(snaps);
});

// restore snapshot content
router.get("/:id/snapshots/:fileId/:snapId", requireAuth, (req, res) => {
  const snap = db.prepare("SELECT * FROM snapshots WHERE id = ?").get(req.params.snapId);
  if (!snap) return res.status(404).json({ error: "Not found" });
  res.json(snap);
});

module.exports = router;
