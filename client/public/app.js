/* ═══════════════════════════════════════════
   CodeHive — app.js
   Auth → Dashboard → Editor (file tree, tabs,
   Monaco, terminal, real-time WS, git)
═══════════════════════════════════════════ */

const API = (location.hostname === "localhost")
  ? "http://localhost:5000/api"
  : "/api";

const WS_BASE = (location.hostname === "localhost")
  ? "ws://localhost:5000"
  : `wss://${location.host}`;

/* ── State ── */
let S = {
  token: localStorage.getItem("ch_token"),
  user:  JSON.parse(localStorage.getItem("ch_user") || "null"),
  room:  null,
  files: [],       // { id, name, path, language }
  folders: [],     // { id, name, path }
  openTabs: [],    // file ids
  activeTab: null, // file id
  editors: {},     // fileId -> monaco model
  activeEditor: null,
  ws: null,
  termWs: null,
  remoteCursors: {},
  decorations: {},
};

/* ══════════════════════════════════════════
   BOOT
══════════════════════════════════════════ */
document.addEventListener("DOMContentLoaded", () => {
  if (S.token && S.user) showDash();
  else show("auth-screen");
});

/* ── Screens ── */
function show(id) {
  document.querySelectorAll(".screen").forEach(s => s.classList.add("hidden"));
  document.getElementById(id).classList.remove("hidden");
}

/* ══════════════════════════════════════════
   AUTH
══════════════════════════════════════════ */
function showTab(t) {
  document.getElementById("form-login").classList.toggle("hidden", t !== "login");
  document.getElementById("form-reg").classList.toggle("hidden", t !== "reg");
  document.getElementById("tab-login").classList.toggle("active", t === "login");
  document.getElementById("tab-reg").classList.toggle("active", t === "reg");
}

async function doLogin(e) {
  e.preventDefault();
  const errEl = document.getElementById("l-err");
  errEl.textContent = "";
  try {
    const r = await post("/auth/login", { email: v("l-email"), password: v("l-pass") });
    if (!r.ok) throw new Error((await r.json()).error);
    const d = await r.json();
    saveSession(d.token, d.user);
    showDash();
  } catch(e){ errEl.textContent = e.message; }
}

async function doRegister(e) {
  e.preventDefault();
  const errEl = document.getElementById("r-err");
  errEl.textContent = "";
  try {
    const r = await post("/auth/register", { username: v("r-user"), email: v("r-email"), password: v("r-pass") });
    if (!r.ok) throw new Error((await r.json()).error);
    const d = await r.json();
    saveSession(d.token, d.user);
    showDash();
  } catch(e){ errEl.textContent = e.message; }
}

function saveSession(token, user) {
  S.token = token; S.user = user;
  localStorage.setItem("ch_token", token);
  localStorage.setItem("ch_user", JSON.stringify(user));
}

function logout() {
  localStorage.clear();
  S.token = null; S.user = null;
  if (S.ws) S.ws.close();
  if (S.termWs) S.termWs.close();
  show("auth-screen");
}

/* ══════════════════════════════════════════
   DASHBOARD
══════════════════════════════════════════ */
async function showDash() {
  show("dash-screen");
  document.getElementById("dash-user").textContent = S.user.username;
  await loadRooms();
}

async function loadRooms() {
  const r = await apiFetch("/rooms");
  const rooms = await r.json();
  const el = document.getElementById("rooms-list");
  if (!rooms.length) {
    el.innerHTML = '<div class="rooms-empty">No rooms yet — create or join one.</div>';
    return;
  }
  el.innerHTML = rooms.map(r => `
    <div class="room-card" onclick="openRoom('${r.id}')">
      <div>
        <strong>${esc(r.name)}</strong>
        <div class="room-meta">
          <span>${r.member_count} member${r.member_count!==1?'s':''}</span>
          <span>by ${esc(r.owner_name)}</span>
          <span>${fmtDate(r.created_at)}</span>
        </div>
      </div>
      <button class="open-btn">Open →</button>
    </div>`).join("");
}

async function createRoom() {
  const name = v("c-room-name").trim();
  if (!name) return;
  const r = await apiFetch("/rooms", { method:"POST", body:{ name } });
  const room = await r.json();
  closeModal("modal-create");
  document.getElementById("c-room-name").value = "";
  await openRoom(room.id);
}

async function joinRoom() {
  const room_id = v("j-room-id").trim();
  const errEl = document.getElementById("j-err");
  errEl.textContent = "";
  try {
    const r = await apiFetch("/rooms/join", { method:"POST", body:{ room_id } });
    if (!r.ok) throw new Error((await r.json()).error);
    closeModal("modal-join");
    await openRoom(room_id);
  } catch(e){ errEl.textContent = e.message; }
}

/* ══════════════════════════════════════════
   OPEN ROOM / EDITOR
══════════════════════════════════════════ */
async function openRoom(roomId) {
  const r = await apiFetch(`/rooms/${roomId}`);
  if (!r.ok) return alert("Could not open room.");
  S.room = await r.json();
  S.files = S.room.files || [];
  S.folders = S.room.folders || [];
  S.openTabs = [];
  S.activeTab = null;
  S.editors = {};
  S.remoteCursors = {};

  // Topbar
  document.getElementById("tb-room-name").textContent = S.room.name;
  document.getElementById("tb-roomid").textContent = roomId.slice(0,8) + "...";

  show("editor-screen");
  renderFileTree();
  renderTabs();
  renderPresence(S.room.members || []);
  loadChat(roomId);

  initMonaco(() => {
    connectWS(roomId);
    connectTerminalWS(roomId);
  });
}

function goToDash() {
  if (S.ws) S.ws.close();
  if (S.termWs) S.termWs.close();
  S.room = null;
  showDash();
}

function copyId() {
  navigator.clipboard.writeText(S.room.id);
  const el = document.getElementById("tb-roomid");
  const orig = el.textContent;
  el.textContent = "Copied!";
  setTimeout(() => el.textContent = orig, 1500);
}

/* ══════════════════════════════════════════
   FILE TREE
══════════════════════════════════════════ */
function renderFileTree() {
  const el = document.getElementById("file-tree");
  if (!S.files.length && !S.folders.length) {
    el.innerHTML = '<div class="ft-empty">No files yet.<br/>Use + file to create one.</div>';
    return;
  }

  // Build tree structure
  const tree = buildTree(S.folders, S.files);
  el.innerHTML = renderNode(tree, 0);
}

function buildTree(folders, files) {
  const root = { folders: [], files: [] };

  // Sort folders and files by path depth then name
  const sortedFolders = [...folders].sort((a,b) => a.path.localeCompare(b.path));
  const sortedFiles = [...files].sort((a,b) => a.path.localeCompare(b.path));

  // Put root-level items
  sortedFolders.forEach(f => {
    if (!f.path.includes("/")) root.folders.push({ ...f, children: { folders:[], files:[] } });
  });
  sortedFiles.forEach(f => {
    if (!f.path.includes("/")) root.files.push(f);
  });

  // Nest deeper items
  sortedFolders.forEach(f => {
    if (f.path.includes("/")) {
      const parentPath = f.path.substring(0, f.path.lastIndexOf("/"));
      const parent = findFolder(root, parentPath);
      if (parent) parent.children.folders.push({ ...f, children: { folders:[], files:[] } });
    }
  });
  sortedFiles.forEach(f => {
    if (f.path.includes("/")) {
      const parentPath = f.path.substring(0, f.path.lastIndexOf("/"));
      const parent = findFolder(root, parentPath);
      if (parent) parent.children.files.push(f);
      else root.files.push(f); // fallback to root
    }
  });

  return root;
}

function findFolder(node, path) {
  for (const f of node.folders) {
    if (f.path === path) return f.children;
    const found = findFolder(f.children, path);
    if (found) return found;
  }
  return null;
}

function renderNode(node, depth) {
  let html = "";
  const indent = depth * 14;

  node.folders.forEach(folder => {
    html += `
      <div class="ft-item folder" style="padding-left:${10+indent}px" onclick="toggleFolder(this, '${folder.id}')">
        <span class="ft-icon">▶</span>
        <span class="ft-name">📁 ${esc(folder.name)}</span>
        <button class="ft-del" onclick="event.stopPropagation();deleteFolder('${folder.id}')" title="Delete">✕</button>
      </div>
      <div class="ft-children" id="fc-${folder.id}" style="display:none">
        ${renderNode(folder.children, depth+1)}
      </div>`;
  });

  node.files.forEach(file => {
    const icon = fileIcon(file.name);
    const isActive = S.activeTab === file.id;
    html += `
      <div class="ft-item${isActive?' active':''}" id="fti-${file.id}" style="padding-left:${10+indent}px" onclick="openFile('${file.id}')">
        <span class="ft-icon">${icon}</span>
        <span class="ft-name">${esc(file.name)}</span>
        <button class="ft-del" onclick="event.stopPropagation();deleteFile('${file.id}')" title="Delete">✕</button>
      </div>`;
  });

  return html;
}

function toggleFolder(el, id) {
  const children = document.getElementById("fc-" + id);
  const icon = el.querySelector(".ft-icon");
  if (!children) return;
  const open = children.style.display !== "none";
  children.style.display = open ? "none" : "block";
  icon.textContent = open ? "▶" : "▼";
}

function fileIcon(name) {
  const ext = name.split(".").pop().toLowerCase();
  const map = { js:"🟨", ts:"🔷", jsx:"🟨", tsx:"🔷", py:"🐍", html:"🟧", css:"🎨", json:"📋", md:"📝", java:"☕", cpp:"⚙️", go:"🐹", rs:"🦀", txt:"📄", sh:"📜" };
  return map[ext] || "📄";
}

/* ══════════════════════════════════════════
   FILES: create / open / close / delete
══════════════════════════════════════════ */
async function createFile() {
  const name = v("nf-name").trim();
  const folder = v("nf-folder").trim();
  const errEl = document.getElementById("nf-err");
  errEl.textContent = "";
  if (!name) { errEl.textContent = "File name required"; return; }

  const filePath = folder ? `${folder}/${name}` : name;
  const ext = name.split(".").pop().toLowerCase();
  const langMap = { js:"javascript", ts:"typescript", jsx:"javascript", tsx:"typescript", py:"python", html:"html", css:"css", json:"json", md:"markdown", java:"java", cpp:"cpp", go:"go", rs:"rust" };
  const language = langMap[ext] || "plaintext";

  try {
    const r = await apiFetch(`/rooms/${S.room.id}/files`, { method:"POST", body:{ name, path: filePath, language } });
    if (!r.ok) throw new Error((await r.json()).error);
    const file = await r.json();
    S.files.push({ ...file, language });
    renderFileTree();
    closeModal("modal-file");
    document.getElementById("nf-name").value = "";
    document.getElementById("nf-folder").value = "";
    openFile(file.id);
    // broadcast to others
    wsSend({ type:"file_created", file: { ...file, language } });
  } catch(e){ errEl.textContent = e.message; }
}

async function createFolder() {
  const name = v("nfold-name").trim();
  const parent = v("nfold-parent").trim();
  const errEl = document.getElementById("nfold-err");
  errEl.textContent = "";
  if (!name) { errEl.textContent = "Folder name required"; return; }

  const folderPath = parent ? `${parent}/${name}` : name;

  try {
    const r = await apiFetch(`/rooms/${S.room.id}/folders`, { method:"POST", body:{ name, path: folderPath } });
    if (!r.ok) throw new Error((await r.json()).error);
    const folder = await r.json();
    S.folders.push(folder);
    renderFileTree();
    closeModal("modal-folder");
    document.getElementById("nfold-name").value = "";
    document.getElementById("nfold-parent").value = "";
    wsSend({ type:"folder_created", folder });
  } catch(e){ errEl.textContent = e.message; }
}

async function openFile(fileId) {
  const file = S.files.find(f => f.id === fileId);
  if (!file) return;

  // Add to tabs if not already open
  if (!S.openTabs.includes(fileId)) S.openTabs.push(fileId);
  S.activeTab = fileId;

  // Load content if not cached
  if (!S.editors[fileId]) {
    const r = await apiFetch(`/rooms/${S.room.id}/files/${fileId}`);
    const data = await r.json();
    file.content = data.content || "";

    if (S.activeEditor) {
      // Create new model
      const uri = monaco.Uri.parse(`file:///${file.path}`);
      let model = monaco.editor.getModel(uri);
      if (!model) {
        model = monaco.editor.createModel(file.content, file.language || "plaintext", uri);
      }
      S.editors[fileId] = model;
    }
  }

  if (S.activeEditor && S.editors[fileId]) {
    S.activeEditor.setModel(S.editors[fileId]);
    document.getElementById("lang-select").value = file.language || "javascript";
    document.getElementById("sb-lang").textContent = file.language || "plaintext";
    document.getElementById("sb-file").textContent = file.path;
  }

  renderTabs();
  renderFileTree();

  // Tell others which file we opened
  wsSend({ type:"file_open", fileId });

  // Load snapshots for this file
  loadSnapshots(fileId);

  // Show terminal panel
  document.getElementById("terminal-panel").style.display = "flex";
  document.getElementById("monaco-root").style.display = "block";
  document.getElementById("editor-empty").style.display = "none";
  if (S.activeEditor) S.activeEditor.layout();
}

function closeTab(fileId, e) {
  e?.stopPropagation();
  S.openTabs = S.openTabs.filter(id => id !== fileId);
  delete S.editors[fileId];

  if (S.activeTab === fileId) {
    S.activeTab = S.openTabs[S.openTabs.length - 1] || null;
    if (S.activeTab) openFile(S.activeTab);
    else {
      document.getElementById("editor-empty").style.display = "flex";
      document.getElementById("monaco-root").style.display = "none";
      document.getElementById("terminal-panel").style.display = "none";
    }
  }
  renderTabs();
}

async function deleteFile(fileId) {
  if (!confirm("Delete this file?")) return;
  await apiFetch(`/rooms/${S.room.id}/files/${fileId}`, { method:"DELETE" });
  S.files = S.files.filter(f => f.id !== fileId);
  closeTab(fileId);
  renderFileTree();
  wsSend({ type:"file_deleted", fileId });
}

async function deleteFolder(folderId) {
  if (!confirm("Delete this folder? Files inside it will remain.")) return;
  await apiFetch(`/rooms/${S.room.id}/folders/${folderId}`, { method:"DELETE" });
  S.folders = S.folders.filter(f => f.id !== folderId);
  renderFileTree();
  wsSend({ type:"folder_deleted", folderId });
}

/* ══════════════════════════════════════════
   TABS
══════════════════════════════════════════ */
function renderTabs() {
  const el = document.getElementById("open-tabs");
  el.innerHTML = S.openTabs.map(id => {
    const file = S.files.find(f => f.id === id);
    if (!file) return "";
    const active = S.activeTab === id;
    return `<div class="file-tab${active?' active':''}" onclick="openFile('${id}')">
      ${fileIcon(file.name)} ${esc(file.name)}
      <span class="tab-close" onclick="closeTab('${id}',event)">×</span>
    </div>`;
  }).join("");
}

/* ══════════════════════════════════════════
   MONACO EDITOR
══════════════════════════════════════════ */
function initMonaco(cb) {
  require.config({ paths: { vs: "https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.44.0/min/vs" } });
  require(["vs/editor/editor.main"], () => {
    const editorEl = document.getElementById("monaco-root");

    if (S.activeEditor) {
      S.activeEditor.dispose();
      S.activeEditor = null;
    }
    editorEl.innerHTML = "";

    S.activeEditor = monaco.editor.create(editorEl, {
      theme: "vs-dark",
      automaticLayout: true,
      fontSize: 14,
      fontFamily: "'JetBrains Mono', monospace",
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      renderLineHighlight: "line",
      cursorBlinking: "smooth",
      smoothScrolling: true,
      lineNumbers: "on",
      wordWrap: "on",
    });

    // Track cursor position in status bar
    S.activeEditor.onDidChangeCursorPosition(e => {
      document.getElementById("sb-pos").textContent = `Ln ${e.position.lineNumber}, Col ${e.position.column}`;
      wsSend({ type:"cursor", fileId: S.activeTab, line: e.position.lineNumber, column: e.position.column });
    });

    // Broadcast code changes
    S.activeEditor.onDidChangeModelContent(() => {
      if (S._remote) return;
      const content = S.activeEditor.getValue();
      wsSend({ type:"code_update", fileId: S.activeTab, content });
    });

    if (cb) cb();
  });
}

function changeLanguage(lang) {
  if (S.activeEditor && S.activeTab) {
    monaco.editor.setModelLanguage(S.activeEditor.getModel(), lang);
    const file = S.files.find(f => f.id === S.activeTab);
    if (file) file.language = lang;
    document.getElementById("sb-lang").textContent = lang;
  }
}

/* ══════════════════════════════════════════
   WEBSOCKET (collab sync)
══════════════════════════════════════════ */
function connectWS(roomId) {
  if (S.ws) S.ws.close();
  S.ws = new WebSocket(`${WS_BASE}/ws?token=${S.token}&roomId=${roomId}`);

  setSyncStatus("connecting");

  S.ws.onopen = () => setSyncStatus("live");
  S.ws.onclose = () => {
    setSyncStatus("off");
    setTimeout(() => { if (S.room?.id === roomId) connectWS(roomId); }, 3000);
  };

  S.ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    switch(msg.type) {
      case "presence":
        renderPresence(msg.users);
        break;
      case "code_update":
        if (msg.fileId === S.activeTab && msg.userId !== S.user.id && S.activeEditor) {
          S._remote = true;
          const pos = S.activeEditor.getPosition();
          S.activeEditor.setValue(msg.content);
          S.activeEditor.setPosition(pos);
          S._remote = false;
          // update cached content
          const file = S.files.find(f => f.id === msg.fileId);
          if (file) file.content = msg.content;
        }
        break;
      case "cursor":
        if (msg.userId !== S.user.id) showRemoteCursor(msg);
        break;
      case "file_created":
        if (!S.files.find(f => f.id === msg.file.id)) {
          S.files.push(msg.file);
          renderFileTree();
        }
        break;
      case "file_deleted":
        S.files = S.files.filter(f => f.id !== msg.fileId);
        closeTab(msg.fileId);
        renderFileTree();
        break;
      case "folder_created":
        if (!S.folders.find(f => f.id === msg.folder.id)) {
          S.folders.push(msg.folder);
          renderFileTree();
        }
        break;
      case "folder_deleted":
        S.folders = S.folders.filter(f => f.id !== msg.folderId);
        renderFileTree();
        break;
      case "chat":
        appendChat(msg);
        break;
    }
  };
}

function wsSend(msg) {
  if (S.ws?.readyState === WebSocket.OPEN) S.ws.send(JSON.stringify(msg));
}

function setSyncStatus(s) {
  const el = document.getElementById("sync-status");
  el.className = "sync-indicator " + s;
  el.textContent = s === "live" ? "● Live" : s === "off" ? "● Disconnected" : "● Connecting";
}

function showRemoteCursor(msg) {
  if (!S.activeEditor || msg.fileId !== S.activeTab) return;
  const key = msg.userId;
  if (S.decorations[key]) {
    S.activeEditor.deltaDecorations(S.decorations[key], []);
  }
  S.decorations[key] = S.activeEditor.deltaDecorations([], [{
    range: new monaco.Range(msg.line, msg.column, msg.line, msg.column + 1),
    options: {
      className: "remote-cursor",
      hoverMessage: { value: msg.username },
      beforeContentClassName: "remote-cursor-label",
      stickiness: 1
    }
  }]);
}

/* ══════════════════════════════════════════
   PRESENCE
══════════════════════════════════════════ */
function renderPresence(users) {
  const el = document.getElementById("presence-list");
  const count = Array.isArray(users) ? users.length : 0;
  document.getElementById("sb-online").textContent = `${count} online`;
  if (!count) { el.innerHTML = ""; return; }
  el.innerHTML = users.map(u => `
    <div class="presence-user">
      <div class="avatar" style="background:${u.color}">${(u.username||"?")[0].toUpperCase()}</div>
      <span>${esc(u.username)}</span>
      ${u.userId === S.user.id ? '<span style="font-size:10px;color:var(--muted)">(you)</span>' : ""}
      ${u.fileId ? `<span style="font-size:10px;color:var(--muted)">${fileIcon(S.files.find(f=>f.id===u.fileId)?.name||"")} </span>` : ""}
    </div>`).join("");
}

/* ══════════════════════════════════════════
   CHAT
══════════════════════════════════════════ */
async function loadChat(roomId) {
  const r = await apiFetch(`/rooms/${roomId}/chat`);
  const msgs = await r.json();
  const el = document.getElementById("chat-messages");
  el.innerHTML = "";
  msgs.forEach(m => appendChat({ ...m, color: "#7c6fff" }));
}

function appendChat(msg) {
  const el = document.getElementById("chat-messages");
  const d = document.createElement("div");
  d.className = "chat-msg";
  d.innerHTML = `<div class="msg-user" style="color:${msg.color||'#7c6fff'}">${esc(msg.username)}</div><div class="msg-text">${esc(msg.content)}</div>`;
  el.appendChild(d);
  el.scrollTop = el.scrollHeight;
}

function sendChat() {
  const inp = document.getElementById("chat-in");
  const text = inp.value.trim();
  if (!text) return;
  wsSend({ type:"chat", content: text });
  inp.value = "";
}

function chatKey(e) { if (e.key === "Enter") sendChat(); }

/* ══════════════════════════════════════════
   SNAPSHOTS
══════════════════════════════════════════ */
async function loadSnapshots(fileId) {
  const el = document.getElementById("snap-list");
  const nameEl = document.getElementById("snap-file-name");
  const file = S.files.find(f => f.id === fileId);
  nameEl.textContent = file ? `(${file.name})` : "";
  try {
    const r = await apiFetch(`/rooms/${S.room.id}/snapshots/${fileId}`);
    const snaps = await r.json();
    el.innerHTML = snaps.length ? snaps.map(s => `
      <div class="snap-item" onclick="restoreSnap('${s.id}')">
        <div class="snap-by">${esc(s.saved_by)}</div>
        <div class="snap-time">${fmtDate(s.created_at)}</div>
        ${s.message ? `<div class="snap-msg">${esc(s.message)}</div>` : ""}
      </div>`).join("") : '<div style="font-size:11px;color:var(--dim);padding:4px">No snapshots yet</div>';
  } catch { el.innerHTML = ""; }
}

async function doSnapshot() {
  if (!S.activeTab || !S.activeEditor) return;
  const message = v("snap-msg");
  const content = S.activeEditor.getValue();
  await apiFetch(`/rooms/${S.room.id}/snapshots`, { method:"POST", body:{ file_id: S.activeTab, content, message } });
  closeModal("modal-snap");
  document.getElementById("snap-msg").value = "";
  loadSnapshots(S.activeTab);
}

async function restoreSnap(snapId) {
  if (!confirm("Restore this snapshot? Current content will be replaced.")) return;
  const r = await apiFetch(`/rooms/${S.room.id}/snapshots/${S.activeTab}/${snapId}`);
  const snap = await r.json();
  if (S.activeEditor) {
    S._remote = true;
    S.activeEditor.setValue(snap.content);
    S._remote = false;
    wsSend({ type:"code_update", fileId: S.activeTab, content: snap.content });
  }
}

/* ══════════════════════════════════════════
   TERMINAL
══════════════════════════════════════════ */
function connectTerminalWS(roomId) {
  if (S.termWs) S.termWs.close();
  S.termWs = new WebSocket(`${WS_BASE}/terminal?token=${S.token}&roomId=${roomId}`);
  S.termWs.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === "output") appendTerminal(msg.data);
  };
}

function appendTerminal(text) {
  const el = document.getElementById("terminal-body");
  // Simple ANSI color rendering
  el.innerHTML += ansiToHtml(text);
  el.scrollTop = el.scrollHeight;
}

function runCode() {
  if (!S.activeTab || !S.activeEditor) {
    appendTerminal("\x1b[31mNo file open.\x1b[0m\r\n$ ");
    return;
  }
  const file = S.files.find(f => f.id === S.activeTab);
  if (!file) return;
  const code = S.activeEditor.getValue();
  if (S.termWs?.readyState === WebSocket.OPEN) {
    S.termWs.send(JSON.stringify({ type:"run", language: file.language, code, filename: file.name }));
  } else {
    appendTerminal("\x1b[31mTerminal not connected.\x1b[0m\r\n");
  }
}

function clearTerminal() {
  document.getElementById("terminal-body").innerHTML = "";
}

// Very basic ANSI → HTML
function ansiToHtml(text) {
  return text
    .replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")
    .replace(/\x1b\[32m(.*?)\x1b\[0m/g,'<span style="color:#3ecf8e">$1</span>')
    .replace(/\x1b\[31m(.*?)\x1b\[0m/g,'<span style="color:#ff5c72">$1</span>')
    .replace(/\x1b\[33m(.*?)\x1b\[0m/g,'<span style="color:#f59e0b">$1</span>')
    .replace(/\x1b\[36m(.*?)\x1b\[0m/g,'<span style="color:#38bdf8">$1</span>')
    .replace(/\x1b\[2m(.*?)\x1b\[0m/g,'<span style="color:#6b6b80">$1</span>')
    .replace(/\x1b\[[0-9;]*m/g,"")
    .replace(/\r\n|\n/g,"<br/>");
}

/* ══════════════════════════════════════════
   GIT
══════════════════════════════════════════ */
function openGitModal() {
  openModal("modal-git");
  loadGitLog();
}

async function loadGitLog() {
  const el = document.getElementById("git-log-list");
  el.innerHTML = '<div style="color:var(--muted);font-size:12px">Loading...</div>';
  try {
    const r = await apiFetch(`/git/${S.room.id}/log`);
    const commits = await r.json();
    el.innerHTML = commits.length ? commits.map(c => `
      <div class="git-commit">
        <div class="gc-hash">${c.hash.slice(0,7)}</div>
        <div class="gc-msg">${esc(c.message)}</div>
        <div class="gc-meta">${esc(c.author_name)} · ${fmtDate(c.date)}</div>
      </div>`).join("") : '<div style="color:var(--muted);font-size:12px">No commits yet — clone a repo first.</div>';
  } catch { el.innerHTML = '<div style="color:var(--muted);font-size:12px">Not a git repo yet.</div>'; }
}

async function gitClone() {
  const url = v("git-clone-url").trim();
  if (!url) return;
  appendTerminal(`\x1b[33m▶ Cloning ${url}...\x1b[0m\r\n`);
  try {
    const r = await apiFetch(`/git/${S.room.id}/clone`, { method:"POST", body:{ repoUrl: url } });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error);
    appendTerminal(`\x1b[32m✓ ${d.message}\x1b[0m\r\n$ `);
    // Reload room to get synced files
    const rr = await apiFetch(`/rooms/${S.room.id}`);
    const room = await rr.json();
    S.files = room.files || [];
    S.folders = room.folders || [];
    renderFileTree();
    closeModal("modal-git");
  } catch(e) {
    appendTerminal(`\x1b[31mClone failed: ${e.message}\x1b[0m\r\n$ `);
  }
}

async function gitPull() {
  appendTerminal(`\x1b[33m▶ Pulling latest...\x1b[0m\r\n`);
  try {
    const r = await apiFetch(`/git/${S.room.id}/pull`, { method:"POST", body:{} });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error);
    appendTerminal(`\x1b[32m✓ Pulled successfully\x1b[0m\r\n$ `);
    const rr = await apiFetch(`/rooms/${S.room.id}`);
    const room = await rr.json();
    S.files = room.files || []; S.folders = room.folders || [];
    renderFileTree();
  } catch(e) { appendTerminal(`\x1b[31mPull failed: ${e.message}\x1b[0m\r\n$ `); }
}

async function gitPush() {
  const message = v("git-commit-msg").trim() || "Update from CodeHive";
  const token = v("git-token").trim();
  appendTerminal(`\x1b[33m▶ Committing and pushing...\x1b[0m\r\n`);
  try {
    const r = await apiFetch(`/git/${S.room.id}/push`, { method:"POST", body:{ message, token } });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error);
    appendTerminal(`\x1b[32m✓ Pushed: "${message}"\x1b[0m\r\n$ `);
    closeModal("modal-git");
    loadGitLog();
  } catch(e) { appendTerminal(`\x1b[31mPush failed: ${e.message}\x1b[0m\r\n$ `); }
}

/* ══════════════════════════════════════════
   MODAL HELPERS
══════════════════════════════════════════ */
function openModal(id) { document.getElementById(id).classList.remove("hidden"); }
function closeModal(id) { document.getElementById(id).classList.add("hidden"); }

/* ══════════════════════════════════════════
   UTILS
══════════════════════════════════════════ */
function v(id) { return document.getElementById(id)?.value || ""; }
function esc(s) { return String(s||"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }
function fmtDate(s) { if (!s) return ""; try { return new Date(s).toLocaleDateString(); } catch { return s; } }
async function apiFetch(path, opts={}) {
  const { method="GET", body } = opts;
  return fetch(`${API}${path}`, { method, headers: { "Content-Type":"application/json", "Authorization":`Bearer ${S.token}` }, body: body ? JSON.stringify(body) : undefined });
}
function post(path, body) { return fetch(`${API}${path}`, { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(body) }); }
