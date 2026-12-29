const http = require("http");
const { WebSocketServer } = require("ws");

const PORT = Number(process.env.PORT || 8080);
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "";
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "https://zynk-gray.vercel.app,http://localhost:3000,http://127.0.0.1:3000,http://localhost:5500,http://127.0.0.1:5500")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const MAX_PAYLOAD = 256 * 1024; // 256 KB per frame
const MAX_BACKPRESSURE = 512 * 1024; // drop video frames if peer queue exceeds 512 KB
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Map<callId, Set<WebSocket>>
const rooms = new Map();

function originAllowed(origin) {
  if (!origin) return true; // non-browser healthchecks / clients
  if (ALLOWED_ORIGINS.includes("*")) return true;
  return ALLOWED_ORIGINS.includes(origin);
}

async function verifySupabaseToken(token) {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return { ok: true, userId: null };
  if (!token) return { ok: false, reason: "missing_token" };
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: {
        Authorization: `Bearer ${token}`,
        apikey: SUPABASE_ANON_KEY
      },
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, reason: "invalid_token" };
    const user = await res.json();
    return { ok: Boolean(user?.id), userId: user?.id || null };
  } catch {
    return { ok: false, reason: "auth_error" };
  }
}

function sendJson(ws, obj) {
  if (ws.readyState === 1) {
    try { ws.send(JSON.stringify(obj)); } catch {}
  }
}

function removeFromRoom(ws) {
  const callId = ws._callId;
  if (!callId) return;
  const set = rooms.get(callId);
  if (!set) return;
  set.delete(ws);
  for (const peer of set) {
    sendJson(peer, { type: "peer-left", peers: set.size });
  }
  if (set.size === 0) rooms.delete(callId);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const origin = req.headers.origin;
  if (origin && originAllowed(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (url.pathname === "/health" || url.pathname === "/") {
    let clients = 0;
    for (const set of rooms.values()) clients += set.size;
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({
      ok: true,
      service: "zynk-wss-relay",
      rooms: rooms.size,
      clients,
      authEnabled: Boolean(SUPABASE_URL && SUPABASE_ANON_KEY),
      ts: Date.now()
    }));
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "Not found" }));
});

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: MAX_PAYLOAD,
  perMessageDeflate: false
});

server.on("upgrade", async (req, socket, head) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  if (url.pathname !== "/ws") {
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
    return;
  }

  const origin = req.headers.origin || "";
  if (!originAllowed(origin)) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }

  const callId = (url.searchParams.get("callId") || "").trim();
  const token = (url.searchParams.get("token") || "").trim();
  if (!UUID_RE.test(callId)) {
    socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
    socket.destroy();
    return;
  }

  const existing = rooms.get(callId);
  if (existing && existing.size >= 2) {
    // Allow reconnecting user to replace their own stale socket
    const authPre = await verifySupabaseToken(token);
    if (!authPre.ok) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    const stale = [...existing].find((s) => authPre.userId && s._userId === authPre.userId);
    if (!stale) {
      socket.write("HTTP/1.1 409 Room Full\r\n\r\n");
      socket.destroy();
      return;
    }
    existing.delete(stale);
    try { stale.terminate(); } catch {}
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws._callId = callId;
      ws._userId = authPre.userId;
      ws._isAlive = true;
      wss.emit("connection", ws, req);
    });
    return;
  }

  const auth = await verifySupabaseToken(token);
  if (!auth.ok) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    ws._callId = callId;
    ws._userId = auth.userId;
    ws._isAlive = true;
    wss.emit("connection", ws, req);
  });
});

wss.on("connection", (ws) => {
  const callId = ws._callId;
  let set = rooms.get(callId);
  if (!set) {
    set = new Set();
    rooms.set(callId, set);
  }
  if (ws._userId) {
    for (const old of set) {
      if (old._userId === ws._userId) {
        set.delete(old);
        try { old.terminate(); } catch {}
      }
    }
  }
  if (set.size >= 2) {
    ws.close(1008, "Room full");
    return;
  }
  set.add(ws);

  sendJson(ws, { type: "joined", callId, peers: set.size });
  for (const peer of set) {
    if (peer !== ws) {
      sendJson(peer, { type: "peer-joined", peers: set.size });
      sendJson(ws, { type: "peer-joined", peers: set.size });
    }
  }

  ws.on("pong", () => { ws._isAlive = true; });

  ws.on("message", (data, isBinary) => {
    const room = rooms.get(callId);
    if (!room) return;
    if (!isBinary) {
      // Small text control frame (mute / cam-off / bye)
      const text = data.toString("utf8");
      if (text.length > 2048) return;
      for (const peer of room) {
        if (peer !== ws && peer.readyState === 1) {
          try { peer.send(text); } catch {}
        }
      }
      return;
    }

    // Binary media frame: byte 0 = 0x01 (video JPEG) | 0x02 (audio PCM16)
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (buf.length < 2) return;
    const packetType = buf[0];

    for (const peer of room) {
      if (peer === ws || peer.readyState !== 1) continue;
      // Drop video frames under backpressure to keep latency low; keep audio flowing
      if (packetType === 0x01 && peer.bufferedAmount > MAX_BACKPRESSURE) continue;
      try { peer.send(buf, { binary: true }); } catch {}
    }
  });

  ws.on("close", () => removeFromRoom(ws));
  ws.on("error", () => removeFromRoom(ws));
});

// Heartbeat every 25s to clean up dead mobile sockets
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws._isAlive === false) {
      removeFromRoom(ws);
      ws.terminate();
      continue;
    }
    ws._isAlive = false;
    try { ws.ping(); } catch {}
  }
}, 25000);

wss.on("close", () => clearInterval(heartbeat));

server.listen(PORT, "0.0.0.0", () => {
  console.log(`ZYNK WSS media relay listening on port ${PORT}`);
});
