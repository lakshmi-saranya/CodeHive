const express = require("express");
const simpleGit = require("simple-git");
const path = require("path");
const fs = require("fs");
const { requireAuth } = require("./auth");
const db = require("./db");
const { getRoomDir } = require("./terminal");

const router = express.Router();

function getGit(roomId) {
  const dir = getRoomDir(roomId);
  return { git: simpleGit(dir), dir };
}

function isMember(roomId, userId) {
  return db.prepare("SELECT * FROM room_members WHERE room_id = ? AND user_id = ?").get(roomId, userId);
}

// Clone a repo into the room workspace
router.post("/:roomId/clone", requireAuth, async (req, res) => {
  const { repoUrl } = req.body;
  if (!repoUrl) return res.status(400).json({ error: "repoUrl required" });
  if (!isMember(req.params.roomId, req.user.id)) return res.status(403).json({ error: "Not a member" });

  const { dir } = getGit(req.params.roomId);

  // Clear dir first
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });

  try {
    const git = simpleGit();
    await git.clone(repoUrl, dir);

    // Sync cloned files into DB
    syncDirToDB(dir, dir, req.params.roomId, req.user.id);
    res.json({ ok: true, message: "Repository cloned successfully" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Pull latest from remote
router.post("/:roomId/pull", requireAuth, async (req, res) => {
  if (!isMember(req.params.roomId, req.user.id)) return res.status(403).json({ error: "Not a member" });
  const { git, dir } = getGit(req.params.roomId);
  try {
    const result = await git.pull();
    syncDirToDB(dir, dir, req.params.roomId, req.user.id);
    res.json({ ok: true, summary: result.summary });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Commit + push
router.post("/:roomId/push", requireAuth, async (req, res) => {
  const { message = "Update from CodeHive", token } = req.body;
  if (!isMember(req.params.roomId, req.user.id)) return res.status(403).json({ error: "Not a member" });

  const { git, dir } = getGit(req.params.roomId);

  // Write all files from DB to disk before committing
  const files = db.prepare("SELECT path, content FROM files WHERE room_id = ?").all(req.params.roomId);
  for (const f of files) {
    const fullPath = path.join(dir, f.path);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, f.content || "", "utf8");
  }

  try {
    await git.addConfig("user.email", req.user.email || "codehive@app.com");
    await git.addConfig("user.name", req.user.username);
    await git.add(".");
    await git.commit(message);

    if (token) {
      // Inject token into remote URL for auth
      const remotes = await git.getRemotes(true);
      const origin = remotes.find(r => r.name === "origin");
      if (origin) {
        const authedUrl = origin.refs.push.replace("https://", `https://${token}@`);
        await git.remote(["set-url", "origin", authedUrl]);
      }
    }

    await git.push();
    res.json({ ok: true, message: "Pushed successfully" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get git log
router.get("/:roomId/log", requireAuth, async (req, res) => {
  if (!isMember(req.params.roomId, req.user.id)) return res.status(403).json({ error: "Not a member" });
  const { git } = getGit(req.params.roomId);
  try {
    const log = await git.log({ maxCount: 10 });
    res.json(log.all);
  } catch {
    res.json([]);
  }
});

// Get current status
router.get("/:roomId/status", requireAuth, async (req, res) => {
  if (!isMember(req.params.roomId, req.user.id)) return res.status(403).json({ error: "Not a member" });
  const { git } = getGit(req.params.roomId);
  try {
    const status = await git.status();
    res.json(status);
  } catch {
    res.json({ isClean: true, files: [] });
  }
});

// Sync files from disk into DB
function syncDirToDB(baseDir, dir, roomId, userId) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const fullPath = path.join(dir, entry.name);
    const relPath = path.relative(baseDir, fullPath).replace(/\\/g, "/");

    if (entry.isDirectory()) {
      const existing = db.prepare("SELECT id FROM folders WHERE room_id = ? AND path = ?").get(roomId, relPath);
      if (!existing) {
        const { v4: uuidv4 } = require("uuid");
        try {
          db.prepare("INSERT INTO folders (id, room_id, name, path, created_by) VALUES (?, ?, ?, ?, ?)").run(uuidv4(), roomId, entry.name, relPath, userId);
        } catch {}
      }
      syncDirToDB(baseDir, fullPath, roomId, userId);
    } else {
      const ext = path.extname(entry.name).slice(1);
      const langMap = { js: "javascript", ts: "typescript", py: "python", html: "html", css: "css", json: "json", md: "markdown", java: "java", cpp: "cpp", go: "go", rs: "rust" };
      const language = langMap[ext] || "plaintext";
      const content = fs.readFileSync(fullPath, "utf8");
      const existing = db.prepare("SELECT id FROM files WHERE room_id = ? AND path = ?").get(roomId, relPath);
      if (!existing) {
        const { v4: uuidv4 } = require("uuid");
        try {
          db.prepare("INSERT INTO files (id, room_id, name, path, content, language, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)").run(uuidv4(), roomId, entry.name, relPath, content, language, userId);
        } catch {}
      } else {
        db.prepare("UPDATE files SET content = ? WHERE room_id = ? AND path = ?").run(content, roomId, relPath);
      }
    }
  }
}

module.exports = router;
