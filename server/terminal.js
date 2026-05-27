const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const WebSocket = require("ws");

// roomId -> { process, clients: Set<ws> }
const sessions = new Map();

function getRoomDir(roomId) {
  const dir = path.join(__dirname, "../data/workspaces", roomId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function setupTerminalWS(server) {
  const wss = new WebSocket.Server({ server, path: "/terminal" });
  const { verifyToken } = require("./auth");
  const db = require("./db");

  wss.on("connection", (ws, req) => {
    const url = new URL(req.url, "http://localhost");
    const token = url.searchParams.get("token");
    const roomId = url.searchParams.get("roomId");

    if (!token || !roomId) return ws.close(4001, "Missing params");
    const payload = verifyToken(token);
    if (!payload) return ws.close(4001, "Invalid token");

    const isMember = db.prepare("SELECT * FROM room_members WHERE room_id = ? AND user_id = ?").get(roomId, payload.userId);
    if (!isMember) return ws.close(4003, "Not a member");

    const workDir = getRoomDir(roomId);

    // Send welcome
    ws.send(JSON.stringify({ type: "output", data: `\x1b[32mCodeHive Terminal\x1b[0m — room: ${roomId.slice(0,8)}...\r\n$ ` }));

    ws.on("message", (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }

      if (msg.type === "run") {
        runCode(ws, msg.language, msg.code, msg.filename || "main", workDir, roomId);
      } else if (msg.type === "input") {
        const session = sessions.get(roomId + "_" + ws._socket.remotePort);
        if (session?.proc) session.proc.stdin.write(msg.data);
      } else if (msg.type === "kill") {
        const key = roomId + "_" + ws._socket.remotePort;
        if (sessions.get(key)?.proc) {
          sessions.get(key).proc.kill();
          sessions.delete(key);
        }
      }
    });

    ws.on("close", () => {
      const key = roomId + "_" + ws._socket?.remotePort;
      if (sessions.get(key)?.proc) {
        sessions.get(key).proc.kill();
        sessions.delete(key);
      }
    });
  });
}

function runCode(ws, language, code, filename, workDir, roomId) {
  const send = (data) => {
    if (ws.readyState === WebSocket.OPEN)
      ws.send(JSON.stringify({ type: "output", data }));
  };

  send(`\r\n\x1b[33m▶ Running ${filename}...\x1b[0m\r\n`);

  let cmd, args, filePath;

  if (language === "javascript" || language === "typescript") {
    filePath = path.join(workDir, filename.endsWith(".js") ? filename : filename + ".js");
    fs.writeFileSync(filePath, code, "utf8");
    cmd = "node";
    args = [filePath];
  } else if (language === "python") {
    filePath = path.join(workDir, filename.endsWith(".py") ? filename : filename + ".py");
    fs.writeFileSync(filePath, code, "utf8");
    cmd = "python3";
    args = [filePath];
  } else if (language === "html") {
    send(`\x1b[36mHTML files render in the Preview panel →\x1b[0m\r\n$ `);
    return;
  } else {
    send(`\x1b[31mLanguage "${language}" execution not supported yet.\x1b[0m\r\n$ `);
    return;
  }

  let proc;
  try {
    proc = spawn(cmd, args, { cwd: workDir, timeout: 30000 });
  } catch (e) {
    send(`\x1b[31mCould not start ${cmd}. Is it installed?\x1b[0m\r\n$ `);
    return;
  }

  const key = roomId + "_" + ws._socket?.remotePort;
  sessions.set(key, { proc });

  proc.stdout.on("data", (d) => send(d.toString().replace(/\n/g, "\r\n")));
  proc.stderr.on("data", (d) => send(`\x1b[31m${d.toString().replace(/\n/g, "\r\n")}\x1b[0m`));
  proc.on("close", (code) => {
    send(`\r\n\x1b[2m[exited with code ${code}]\x1b[0m\r\n$ `);
    sessions.delete(key);
  });
  proc.on("error", (e) => {
    send(`\x1b[31mError: ${e.message}\x1b[0m\r\n$ `);
  });
}

module.exports = { setupTerminalWS, getRoomDir };
