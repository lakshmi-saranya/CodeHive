# CodeHive

A real-time collaborative code editor — like VSCode Live Share but in the browser.

## Features

- **VSCode-style layout** — file explorer, tabs, Monaco editor, terminal, status bar
- **Real-time collaboration** — see teammates' changes as they type
- **Live presence** — see who's online and which file they're editing
- **Terminal** — run JavaScript and Python directly in the browser
- **Git integration** — clone repos, pull updates, commit and push
- **Team chat** — built-in chat panel while you code
- **Snapshots** — save and restore file versions (like mini commits)
- **File tree** — create folders and files, nested structure per workspace

## Stack

| Layer | Tech |
|---|---|
| Frontend | Vanilla JS, Monaco Editor (VSCode engine) |
| Backend | Node.js, Express |
| Real-time | WebSockets (ws) |
| Database | SQLite (Node 22 built-in, zero deps) |
| Auth | bcryptjs + JWT |
| Git | simple-git |

## Requirements

- **Node.js v22+** (uses built-in SQLite)
- Python 3 (optional, for running Python files in terminal)
- Git (optional, for git integration features)

## Setup

```bash
# 1. Install dependencies
npm install

# 2. Copy env file (optional for local dev)
cp .env.example .env

# 3. Start
npm start

# Dev mode (auto-restart on changes)
npm run dev
```

Open **http://localhost:5000**

## How to use

1. Register an account
2. Create a room → share the **Room ID** with teammates
3. They go to the app → Join room → paste the ID
4. Create files, write code, see changes in real time
5. Use **▶ Run** in the terminal to execute your code
6. Use **⎇ Git** to clone a repo or push your work to GitHub

## Deploy

Works on Railway, Render, or Fly.io. Set `NODE_ENV=production` and `JWT_SECRET` env vars.
