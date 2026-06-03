require("dotenv").config();
const express = require("express");
const http = require("http");
const cors = require("cors");
const path = require("path");

const { router: authRouter } = require("./auth");
const roomsRouter = require("./rooms");
const gitRouter = require("./git");
const { setupWebSocket } = require("./websocket");
const { setupTerminalWS } = require("./terminal");

const app = express();
const server = http.createServer(app);

app.use(cors({
  origin: process.env.NODE_ENV === "production"
    ? process.env.ALLOWED_ORIGIN || "*"
    : "*"
}));
app.use(express.json({ limit: "10mb" }));

app.use("/api/auth", authRouter);
app.use("/api/rooms", roomsRouter);
app.use("/api/git", gitRouter);
app.get("/api/health", (_, res) => res.json({ ok: true }));

app.use(express.static(path.join(__dirname, "../client/public")));
app.get("*", (_, res) => res.sendFile(path.join(__dirname, "../client/public/index.html")));

setupWebSocket(server);
setupTerminalWS(server);

const PORT = process.env.PORT || 5000;
server.listen(PORT, "0.0.0.0", () => {
  console.log(`CodeHive running → http://localhost:${PORT}`);
});