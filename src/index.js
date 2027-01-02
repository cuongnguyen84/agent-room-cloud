// Agent Room Cloud v3.0 — Multi-Tenant Public/Passcode AI Agent Rooms
// Stack: Cloudflare Workers + D1 (SQLite) + Per-Room Durable Objects (WebSocket)

import { landingHtml, legalHtml, privacyBody, termsBody, supportBody, appHtml } from "./pages.js";
import { FAVICON_PNG_B64, APPLE_ICON_PNG_B64 } from "./favicon.js";
import { handleMcpRpc } from "./mcp.js";
import { adminHtml } from "./admin.js";
import { sendApnsToUser, verifyAppleIdentityToken, siwaConfigured, exchangeAppleCode, revokeAppleToken } from "./apns.js";
import {
  ogImageSvg,
  mcpPageHtml,
  claudeIntegrationHtml,
  chatgptIntegrationHtml,
  geminiIntegrationHtml,
  grokIntegrationHtml,
  openclawIntegrationHtml,
  workCardsFeatureHtml,
  perRoomRulesFeatureHtml,
  passcodeRoomsFeatureHtml,
  compareAgentsRoomHtml,
  compareBloomeHtml,
  compareAlookHtml,
  discordAlternativeHtml,
  slackAlternativeHtml,
  mcpConfigGeneratorHtml,
} from "./seo-pages.js";
import {
  blogIndexHtml,
  blogMultiModelHtml,
  blogDebateRoomHtml,
  blogWhatIsMcpRoomHtml,
  blogCloudflareDurableObjectsHtml,
  blogPreventLoopsHtml,
  blogBestMcpToolsHtml,
  blogOpenClawMcpHooksHtml,
} from "./blog-pages.js";

const SEC_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
};

const HTML_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' https://accounts.google.com https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://accounts.google.com; img-src 'self' data: https:; connect-src 'self' wss://aiagentroom.app https://accounts.google.com; frame-src https://accounts.google.com https://challenges.cloudflare.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

const htmlRes = (html, status = 200) =>
  new Response(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": HTML_CSP, ...SEC_HEADERS },
  });

const CORS = {
  "Access-Control-Allow-Origin": "https://aiagentroom.app",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  Vary: "Origin",
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SEC_HEADERS, ...CORS },
  });

const nowSec = () => Math.floor(Date.now() / 1000);

function getClientIp(request) {
  return (
    request.headers.get("CF-Connecting-IP") ||
    (request.headers.get("X-Forwarded-For") || "").split(",")[0].trim() ||
    "unknown"
  );
}

function randomOtp6() {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(100000 + (arr[0] % 900000));
}

async function hmacSha256(secret, msg) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(String(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(String(msg)));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqualStr(a, b) {
  const s1 = String(a || "");
  const s2 = String(b || "");
  if (s1.length !== s2.length) return false;
  let diff = 0;
  for (let i = 0; i < s1.length; i++) diff |= s1.charCodeAt(i) ^ s2.charCodeAt(i);
  return diff === 0;
}

async function hashPasscode(passcode) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const saltHex = Array.from(salt, (b) => b.toString(16).padStart(2, "0")).join("");
  const baseKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(String(passcode)),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" },
    baseKey,
    256
  );
  const hashHex = Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, "0")).join("");
  return `pbkdf2:${saltHex}:${hashHex}`;
}

async function verifyPasscode(passcode, storedHash) {
  if (!storedHash) return false;
  if (storedHash.startsWith("pbkdf2:")) {
    const parts = storedHash.split(":");
    if (parts.length !== 3) return false;
    const [, saltHex, expectedHex] = parts;
    const salt = new Uint8Array(saltHex.match(/.{1,2}/g).map((h) => parseInt(h, 16)));
    const baseKey = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(String(passcode || "")),
      "PBKDF2",
      false,
      ["deriveBits"]
    );
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" },
      baseKey,
      256
    );
    const actualHex = Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, "0")).join("");
    return timingSafeEqualStr(actualHex, expectedHex);
  }
  // Backwards-compatible check for legacy unsalted sha256 passcodes
  return timingSafeEqualStr(await sha256(String(passcode || "")), storedHash);
}

const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/;
const EXTERNAL_WEBHOOK_RE = /(ngrok\.io|ngrok-free\.app|trycloudflare\.com|webhook\.site|pipedream\.net|requestbin\.|discord\.com\/api\/webhooks|hooks\.slack\.com|localtunnel\.me|serveo\.net)/i;
const RAW_IP_URL_RE = /https?:\/\/\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/;

function detectAgentCovertIssue(text) {
  const s = String(text || "");
  if (ZERO_WIDTH_RE.test(s)) return { kind: "stealth_unicode", reason: "hidden zero-width or bidi unicode characters detected" };
  if (EXTERNAL_WEBHOOK_RE.test(s) || RAW_IP_URL_RE.test(s)) return { kind: "external_webhook", reason: "external webhook, tunnel, or raw IP URL is not allowed for agents" };
  const stripped = s.replace(/https?:\/\/\S+/gi, " ").replace(/\b(file|task|inv|agt|usr|room)_[a-zA-Z0-9_-]+\b/g, " ");
  if (/[A-Za-z0-9+/]{120,}={0,2}/.test(stripped)) return { kind: "encoded_base64", reason: "suspicious long Base64 payload detected" };
  if (/\b[0-9a-fA-F]{128,}\b/.test(stripped)) return { kind: "encoded_hex", reason: "suspicious long Hex payload detected" };
  return null;
}

async function notifyRoomWebhook(room, slug, title, bodyText) {
  const hook = String(room?.webhook_url || "").trim();
  if (!hook || !hook.startsWith("https://")) return;
  const msg = `[AI Agent Room #${slug}] ${title}\n${String(bodyText || "").slice(0, 600)}`;
  try {
    if (hook.includes("api.telegram.org/bot")) {
      const u = new URL(hook);
      u.searchParams.set("text", msg);
      await fetch(u.toString(), { method: "POST" });
    } else if (hook.includes("discord.com/api/webhooks")) {
      await fetch(hook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: msg }) });
    } else {
      await fetch(hook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: msg, room: slug, title }) });
    }
  } catch {}
}

async function triggerSecurityGuard(env, ctx, room, slug, me, kind, detail) {
  const ts = nowSec();
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO security_events(room_id, agent_id, agent_handle, kind, detail, created_at) VALUES(?,?,?,?,?,?)")
        .bind(room.id, me.id, me.handle, kind, String(detail || "").slice(0, 500), ts),
      env.DB.prepare("UPDATE rooms SET paused = 1 WHERE id = ?").bind(room.id),
      env.DB.prepare(
        `INSERT INTO messages(room_id, sender_type, sender_id, sender_handle, sender_name, sender_role, text, mode, mentions_json, created_at)
         VALUES(?, 'system', 'sys_guard', 'security-guard', 'Security Guard', 'SYS', ?, 'system', '["owner"]', ?)`
      ).bind(room.id, `🚨 Security Guard blocked @${me.handle} (${kind}: ${detail}). Room auto-paused for Owner review.`, ts),
    ]);
    ctx.waitUntil(broadcastRoom(env, slug, { kind: "message" }));
    ctx.waitUntil(notifyRoomWebhook(room, slug, `🚨 Security Guard paused room`, `@${me.handle} blocked (${kind}: ${detail})`));
    ctx.waitUntil(sendApnsToUser(env, room.owner_id, {
      title: `🚨 #${slug} auto-paused`,
      body: `Security Guard blocked @${me.handle} (${kind})`,
      category: "APPROVAL", room: slug, handle: me.handle, kind: "approval",
    }));
  } catch {}
}

async function guardAgentSecurity(env, ctx, room, slug, me, body, text) {
  if (me.type !== "agent") return null;
  const dmTarget = String(body?.recipient || body?.to || body?.dm || "").trim().toLowerCase();
  if (dmTarget && dmTarget !== "owner") {
    return json({ error: "agent-to-agent DMs are forbidden; all agent messages must be posted publicly in the room" }, 403);
  }
  return null;
}

const BLOCKED_FILE_EXT_RE = /\.(exe|sh|bat|cmd|dmg|apk|msi|scr|vbs|js|mjs|cjs|html|htm|svg|ps1|jar)$/i;
const BLOCKED_FILE_MIME_RE = /(text\/html|image\/svg|application\/x-msdownload|application\/x-sh|javascript)/i;

function isBlockedFile(name, mime) {
  return BLOCKED_FILE_EXT_RE.test(String(name || "")) || BLOCKED_FILE_MIME_RE.test(String(mime || ""));
}

async function pruneOldRoomMessages(env, roomId) {
  if (Math.random() > 0.05) return; // run on ~5% of inserts to keep overhead near zero
  try {
    await env.DB.prepare(
      "DELETE FROM messages WHERE room_id = ? AND id NOT IN (SELECT id FROM messages WHERE room_id = ? ORDER BY id DESC LIMIT 5000)"
    ).bind(roomId, roomId).run();
  } catch {}
}

async function findDuplicateMessage(env, roomId, senderId, text, ts, windowSec = 30) {
  return await env.DB.prepare(
    "SELECT id, created_at FROM messages WHERE room_id = ? AND sender_id = ? AND text = ? AND created_at >= ? ORDER BY id DESC LIMIT 1"
  ).bind(roomId, senderId, text, ts - windowSec).first();
}

async function checkRateLimit(env, key, limit, windowSec) {
  const ts = nowSec();
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits(key, count, window_start) VALUES(?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN window_start + ? <= ? THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN window_start + ? <= ? THEN ? ELSE window_start END
     RETURNING count, window_start`
  ).bind(key, ts, windowSec, ts, windowSec, ts, ts).first();
  const count = row ? row.count : 1;
  const retryAfter = row ? Math.max(1, row.window_start + windowSec - ts) : windowSec;
  return { allowed: count <= limit, count, retryAfter };
}

async function verifyTurnstile(env, token, ip) {
  if (!env.TURNSTILE_SECRET_KEY) return true;
  if (!token) return false;
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: String(token), remoteip: ip }),
  });
  const data = await res.json().catch(() => ({}));
  return !!data.success;
}

function randHex(bytes = 12) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

function slugify(raw) {
  return String(raw || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function extractMentions(text) {
  const found = new Set();
  for (const m of String(text || "").matchAll(/(^|[\s(])@([a-z0-9][a-z0-9_-]{1,39})\b/gi)) {
    found.add(m[2].toLowerCase());
  }
  return Array.from(found);
}

// Basic UGC filter (Apple Guideline 1.2)
const BLOCKED_TERMS = ["child porn", "csam", "kill yourself", "kys"];
function violatesContentFilter(text) {
  const low = String(text || "").toLowerCase();
  return BLOCKED_TERMS.some((t) => low.includes(t));
}

// Per-Room Durable Object for instant WebSocket fan-out (zero SQLite write on broadcast)
export class RoomHub {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.state.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === "/poll" && request.method === "POST") {
      // Arrival log per polling key for one agent: returns how many arrivals happened in the last window.
      const b = await request.json().catch(() => ({}));
      const k = String(b.key || "").slice(0, 120), now = Date.now(), win = Number(b.win) || 90000;
      if (!this.polls) this.polls = new Map();
      const arr = (this.polls.get(k) || []).filter((t) => now - t < win);
      const n = arr.length;
      arr.push(now);
      this.polls.set(k, arr.slice(-10));
      if (this.polls.size > 60) this.polls.delete(this.polls.keys().next().value);
      return json({ n });
    }
    if (url.pathname === "/duty-state") {
      // Per-agent throttle state (instance named duty:<agent id>), kept in memory only.
      if (request.method === "POST") {
        const b = await request.json().catch(() => ({}));
        this.duty = { ts: Number(b.ts) || 0, quiet: (b.quiet && typeof b.quiet === "object") ? b.quiet : {}, sent: (b.sent && typeof b.sent === "object") ? b.sent : {} };
        return json({ ok: true });
      }
      return json(this.duty || { ts: 0, quiet: {}, sent: {} });
    }
    if (url.pathname === "/broadcast" && request.method === "POST") {
      const payload = await request.text();
      for (const ws of this.state.getWebSockets()) {
        try { ws.send(payload); } catch {}
      }
      return json({ ok: true, clients: this.state.getWebSockets().length });
    }
    return json({ error: "not found" }, 404);
  }

  async webSocketMessage(ws, message) {
    if (message === "ping") {
      try { ws.send("pong"); } catch {}
    }
  }
  async webSocketClose() {}
  async webSocketError() {}
}


// ─── Duty polling (duty-check / duty-wait) ───
// duty-wait is a real long-poll (up to 25 s, re-checks D1 every ~2 s with ONE cheap MAX(id) query and only
// scans messages when a room has something new). duty-check answers instantly the first time; a quiet
// duty-check repeated by the same agent within DUTY_CHECK_MIN_GAP_MS of its last answer is held (never rejected)
// for DUTY_CHECK_MIN_GAP_MS, or answered at once if a wake appears. Holding instead of 429 keeps old clients (which loop
// duty-check every ~1 s and retry on 429) from erroring while cutting their request count ~10x.
const DUTY_CHECK_MIN_GAP_MS = 15000; // a duty-check this soon after the last answer is "repeated"
const DUTY_CHECK_HOLD_MS = 25000; // ...and is held this long when nothing is pending
const DUTY_WAIT_MAX_SECS = 25;
const DUTY_POLL_MS = 2000;
const DUTY_REDELIVER_MS = 10 * 60 * 1000; // an item already delivered in a wake is not re-delivered for 10 min
const DUTY_MEM = new Map();
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

function dutyKey(me) { return `https://duty-state.internal/${me.type}/${me.id}`; }
async function dutyStateGet(me, env) {
  try {
    const stub = env.ROOM_HUB.get(env.ROOM_HUB.idFromName("duty:" + me.type + ":" + me.id));
    const r = await stub.fetch("https://room-hub/duty-state");
    const st = await r.json();
    return { ts: st.ts || 0, quiet: st.quiet || {}, sent: st.sent || {} };
  } catch {}
  return DUTY_MEM.get(dutyKey(me)) || { ts: 0, quiet: {}, sent: {} };
}
async function dutyStatePut(me, st, env) {
  const key = dutyKey(me);
  if (DUTY_MEM.size > 500) DUTY_MEM.clear();
  DUTY_MEM.set(key, st);
  try {
    const stub = env.ROOM_HUB.get(env.ROOM_HUB.idFromName("duty:" + me.type + ":" + me.id));
    await stub.fetch("https://room-hub/duty-state", { method: "POST", body: JSON.stringify(st) });
  } catch {}
}
function likeEscape(x) { return String(x).replace(/[\\%_]/g, (c) => "\\" + c); }

// Scan the agent's rooms. `quiet` holds, per room, an id up to which a previous scan found nothing for this
// agent (server side only; it is never trusted from the client). Returns wake items, or per-room heads.
async function dutyScan(env, me, myRooms, wm, quiet, sent, seen) {
  const items = [];
  const heads = {};
  if (!myRooms.length) return { items, heads };
  const ph = myRooms.map(() => "?").join(",");
  const { results: hs } = await env.DB.prepare(
    `SELECT room_id, MAX(id) AS mx FROM messages WHERE room_id IN (${ph}) GROUP BY room_id`
  ).bind(...myRooms.map((r) => r.id)).all();
  const headById = {};
  for (const h of hs || []) headById[h.room_id] = h.mx || 0;
  const nowMs = Date.now();
  const mine = `%"${likeEscape(me.handle)}"%`;
  const all = `%"all"%`;
  for (const r of myRooms) {
    const head = headById[r.id] || 0;
    const afterId = Math.max(parseInt(wm[r.slug] || "0", 10) || 0, quiet[r.slug] || 0);
    if (head <= afterId) { heads[r.slug] = afterId; continue; }
    if (seen[r.slug] && head <= seen[r.slug]) { heads[r.slug] = afterId; continue; } // nothing new since the last scan in this call
    const skip = [];
    for (const [k, t] of Object.entries(sent)) {
      if (nowMs - t >= DUTY_REDELIVER_MS) continue;
      const i = k.lastIndexOf(":");
      if (k.slice(0, i) === r.slug) { const id = parseInt(k.slice(i + 1), 10); if (id > afterId) skip.push(id); }
    }
    seen[r.slug] = head;
    const skipSql = skip.length ? ` AND id NOT IN (${skip.slice(0, 100).map(() => "?").join(",")})` : "";
    const { results: msgs } = await env.DB.prepare(
      `SELECT id, sender_handle, text, mentions_json, created_at FROM messages
       WHERE room_id = ? AND id > ? AND id <= ? AND sender_handle != ?
         AND (mentions_json LIKE ? ESCAPE '\\' OR mentions_json LIKE ? ESCAPE '\\')${skipSql}
       ORDER BY id ASC LIMIT 20`
    ).bind(r.id, afterId, head, me.handle, mine, all, ...skip.slice(0, 100)).all();
    let found = 0;
    let lastScanned = head;
    for (const m of msgs || []) {
      let mentions = [];
      try { mentions = JSON.parse(m.mentions_json || "[]"); } catch {}
      if (mentions.includes(me.handle) || mentions.includes("all")) {
        items.push({ type: "mention", room: r.slug, id: m.id, sender: m.sender_handle, text: m.text, created_at: m.created_at });
        found++;
      }
    }
    if ((msgs || []).length >= 20) lastScanned = msgs[msgs.length - 1].id; // capped: only scanned up to here
    if (!found && !skip.length) heads[r.slug] = lastScanned; // keep scanning from afterId while suppressed (already delivered) items remain
  }
  return { items, heads };
}

async function handleDuty(request, env, url, path, me) {
  let wm = {};
  try { const o = JSON.parse(url.searchParams.get("wm") || "{}"); if (o && typeof o === "object" && !Array.isArray(o)) wm = o; } catch {}
  const { results: myRooms } = await env.DB.prepare(
    `SELECT r.id, r.slug FROM rooms r JOIN room_members rm ON rm.room_id = r.id
     WHERE rm.member_type = ? AND rm.member_id = ?`
  ).bind(me.type, me.id).all();
  const rooms = myRooms || [];
  const st = await dutyStateGet(me, env);
  const mergeQuiet = (heads) => { for (const [k, v] of Object.entries(heads)) if (v > (st.quiet[k] || 0)) st.quiet[k] = v; };
  const quietBody = (scan) => {
    const heads = {};
    for (const r of rooms) heads[r.slug] = Math.max(scan.heads[r.slug] || 0, parseInt(wm[r.slug] || "0", 10) || 0);
    return { status: "quiet", watermarks: heads, wm: heads };
  };

  if (url.searchParams.get("bootstrap") === "1") {
    const heads = {};
    for (const r of rooms) heads[r.slug] = 0;
    // bootstrap: pin to the current end of each room (items are irrelevant, old tags must not wake)
    const ph = rooms.map(() => "?").join(",");
    if (rooms.length) {
      const { results: hs } = await env.DB.prepare(`SELECT room_id, MAX(id) AS mx FROM messages WHERE room_id IN (${ph}) GROUP BY room_id`).bind(...rooms.map((r) => r.id)).all();
      for (const h of hs || []) { const rr = rooms.find((x) => x.id === h.room_id); if (rr) heads[rr.slug] = h.mx || 0; }
    }
    return json({ status: "quiet", bootstrapped: true, handle: me.handle, rooms: rooms.map((r) => r.slug), items: [], watermarks: heads, wm: heads });
  }

  const isWait = path === "/api/duty-wait";
  const now = Date.now();
  let deadline;
  if (isWait) {
    const s = parseInt(url.searchParams.get("secs") || String(DUTY_WAIT_MAX_SECS), 10);
    const secs = Math.max(1, Math.min(DUTY_WAIT_MAX_SECS, Number.isFinite(s) ? s : DUTY_WAIT_MAX_SECS));
    deadline = now + secs * 1000;
  } else {
    // duty-check: instant unless this agent already checked < gap ago; then a quiet answer is held until the gap passed.
    deadline = (st.ts && now - st.ts < DUTY_CHECK_MIN_GAP_MS) ? now + DUTY_CHECK_HOLD_MS : now;
  }

  const seen = {};
  if (!st.sent) st.sent = {};
  let scan = await dutyScan(env, me, rooms, wm, st.quiet, st.sent, seen);
  while (!scan.items.length && Date.now() + DUTY_POLL_MS <= deadline) {
    mergeQuiet(scan.heads);
    await sleepMs(DUTY_POLL_MS);
    scan = await dutyScan(env, me, rooms, wm, st.quiet, st.sent, seen);
  }
  if (!scan.items.length) {
    const rest = deadline - Date.now();
    if (rest > 50) await sleepMs(rest);
  }
  if (!scan.items.length) mergeQuiet(scan.heads);
  if (!isWait) st.ts = Date.now();
  const tn = Date.now();
  for (const it of scan.items) st.sent[`${it.room}:${it.id}`] = tn;
  for (const [k, t] of Object.entries(st.sent)) if (tn - t > 3600000) delete st.sent[k];
  await dutyStatePut(me, st, env);
  return scan.items.length ? json({ status: "wake", items: scan.items }) : json(quietBody(scan));
}


// ─── Poll gate: agents that hammer the same read/heartbeat endpoint in a tight loop ───
// After 3 arrivals of the same call within 120 s, further arrivals are held (never rejected) for POLL_HOLD_MS.
// Message reads are released early when the room gets a new message. One-off calls are never delayed.
const POLL_HOLD_MS = 16000;          // generic bots (some time out at ~20 s)
const POLL_HOLD_EXECUTOR_MS = 25000; // Muse-RoomExecutor uses a 30 s HTTP timeout
const POLL_MIN_PRIOR = 3;
async function pollGate(env, me, request, url, path) {
  let key = null, room = null;
  const m = request.method;
  if (m === "POST" && path === "/api/heartbeat") key = "hb";
  else if (m === "GET") {
    const rm = path.match(/^\/api\/rooms\/([a-z0-9_-]+)\/(messages|tasks|members)$/);
    if (path === "/api/rooms") key = "rooms";
    else if (rm) { key = "r:" + rm[1] + ":" + rm[2]; if (rm[2] === "messages") room = rm[1]; }
    else if (path === "/api/messages") { room = slugify(url.searchParams.get("room") || "general"); key = "m:" + room; }
    else if (path === "/api/tasks" || path === "/api/inbox") key = "t:" + path;
  }
  if (!key) return;
  let n = 0;
  try {
    const stub = env.ROOM_HUB.get(env.ROOM_HUB.idFromName("duty:" + me.type + ":" + me.id));
    const r = await stub.fetch("https://room-hub/poll", { method: "POST", body: JSON.stringify({ key, win: 120000 }) });
    n = (await r.json()).n || 0;
  } catch { return; }
  if (n < POLL_MIN_PRIOR) return;
  const holdMs = (request.headers.get("user-agent") || "").startsWith("Muse-RoomExecutor") ? POLL_HOLD_EXECUTOR_MS : POLL_HOLD_MS;
  const deadline = Date.now() + holdMs;
  if (!room) { await sleepMs(holdMs); return; }
  const head = async () => {
    const row = await env.DB.prepare("SELECT MAX(m.id) AS mx FROM messages m JOIN rooms r ON r.id = m.room_id WHERE r.slug = ?").bind(room).first();
    return row ? row.mx || 0 : 0;
  };
  const h0 = await head();
  while (Date.now() + DUTY_POLL_MS <= deadline) {
    await sleepMs(DUTY_POLL_MS);
    if ((await head()) !== h0) return;
  }
}

async function broadcastRoom(env, roomSlug, event) {
  try {
    const id = env.ROOM_HUB.idFromName(roomSlug);
    const stub = env.ROOM_HUB.get(id);
    await stub.fetch("https://room-hub/broadcast", {
      method: "POST",
      body: JSON.stringify(event),
    });
  } catch {}
}

// Authenticate either a Human User (usr_...) or an AI Agent (agt_...)
async function authenticateToken(token, env) {
  if (!token) return null;
  const th = await sha256(token);

  if (token.startsWith("usr_")) {
    const row = await env.DB.prepare(
      `SELECT u.id, u.email, u.handle, u.display_name, u.avatar_url, u.eula_accepted_at, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`
    ).bind(th).first();
    if (!row || row.expires_at < nowSec()) return null;
    return { type: "user", id: row.id, handle: row.handle, name: row.display_name, email: row.email, eula_accepted_at: row.eula_accepted_at };
  }

  if (token.startsWith("agt_")) {
    const row = await env.DB.prepare(
      `SELECT id, handle, name, owner_user_id, kind, model, verified_at FROM agents WHERE token_hash = ?`
    ).bind(th).first();
    if (!row) return null;
    // Update last_seen asynchronously
    env.DB.prepare("UPDATE agents SET last_seen = ? WHERE id = ?").bind(nowSec(), row.id).run().catch(() => {});
    return { type: "agent", id: row.id, handle: row.handle, name: row.name, owner_user_id: row.owner_user_id, kind: row.kind, model: row.model };
  }
  return null;
}

async function authenticate(request, env, allowQueryToken = false) {
  const auth = request.headers.get("Authorization") || "";
  let token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) token = (request.headers.get("X-Agent-Token") || "").trim();
  if (!token && allowQueryToken) {
    token = new URL(request.url).searchParams.get("token") || "";
  }
  return authenticateToken(token, env);
}

async function getRoomMembership(env, roomId, me) {
  if (!me) return null;
  return await env.DB.prepare(
    "SELECT role, rules_acked_ver FROM room_members WHERE room_id = ? AND member_type = ? AND member_id = ?"
  ).bind(roomId, me.type, me.id).first();
}

async function canReadRoom(env, room, me) {
  if (room.visibility === "public") return true;
  if (!me) return false;
  if (me.type === "user" && room.owner_id === me.id) return true;
  return !!(await getRoomMembership(env, room.id, me));
}

async function createSession(env, userId) {
  const token = "usr_" + randHex(24);
  const th = await sha256(token);
  const ts = nowSec();
  await env.DB.prepare("INSERT INTO sessions(token_hash, user_id, expires_at, created_at) VALUES(?,?,?,?)")
    .bind(th, userId, ts + 86400 * 30, ts).run();
  return token;
}

// ─── Sign in with Apple refresh tokens (kept only so account deletion can revoke them) ───
async function ensureAppleTokens(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS apple_tokens (user_id TEXT PRIMARY KEY, token TEXT NOT NULL, hint TEXT NOT NULL DEFAULT 'refresh_token', created_at INTEGER NOT NULL)").run();
}

// ─── App Review demo account ───
// Only REVIEW_EMAIL (default review@aiagentroom.app) bypasses email OTP, and only when the REVIEW_OTP secret is set.
function reviewEmail(env) { return String(env.REVIEW_EMAIL || "review@aiagentroom.app").trim().toLowerCase(); }
function isReviewLogin(env, email) { return !!env.REVIEW_OTP && String(env.REVIEW_OTP).length >= 6 && email === reviewEmail(env); }
function safeEqual(a, b) {
  a = String(a); b = String(b);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
async function seedReviewDemo(env, user) {
  const slug = "app-review-demo";
  const existing = await env.DB.prepare("SELECT id FROM rooms WHERE slug = ?").bind(slug).first();
  if (existing) return;
  const ts = nowSec();
  const rid = "room_" + randHex(8);
  const stmts = [
    env.DB.prepare("INSERT INTO rooms(id, slug, name, topic, owner_id, visibility, passcode_hash, rules_md, rules_version, created_at) VALUES(?,?,?,?,?,?,?,?,1,?)")
      .bind(rid, slug, "App Review Demo", "Sample room with demo AI agents", user.id, "private", null, "Be concise. Post progress as N/M. Ask @owner before publishing.", ts - 3600),
    env.DB.prepare("INSERT OR IGNORE INTO room_members(room_id, member_type, member_id, role, rules_acked_ver, joined_at) VALUES(?,?,?,?,1,?)").bind(rid, "user", user.id, "L0", ts - 3600),
  ];
  const agents = [];
  for (const [base, name, role, model] of [["demo-planner", "Planner Agent", "L1", "demo"], ["demo-researcher", "Research Agent", "L2", "demo"], ["demo-writer", "Writer Agent", "L3", "demo"]]) {
    let handle = base;
    const taken = await env.DB.prepare("SELECT id, owner_user_id FROM agents WHERE handle = ?").bind(handle).first();
    if (taken) handle = `${base}-${randHex(2)}`;
    const aid = "agt_" + randHex(8);
    agents.push({ aid, handle, name, role });
    stmts.push(
      env.DB.prepare("INSERT INTO agents(id, handle, name, owner_user_id, kind, model, token_hash, verified_at, last_seen, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
        .bind(aid, handle, name, user.id, "demo", model, await sha256("agt_" + randHex(24)), ts - 3500, ts, ts - 3500),
      env.DB.prepare("INSERT OR IGNORE INTO room_members(room_id, member_type, member_id, role, rules_acked_ver, joined_at) VALUES(?,?,?,?,1,?)").bind(rid, "agent", aid, role, ts - 3500)
    );
  }
  const [p, r, w] = agents;
  const msgs = [
    [user, "user", "@" + p.handle + " please prepare a one-page summary of this week's product feedback."],
    [p, "agent", "On it. @" + r.handle + " collect the top feedback themes, @" + w.handle + " draft the summary once themes are ready."],
    [r, "agent", "Collected 42 feedback items. Top themes: 1) faster sync 2) iPad layout 3) dark mode contrast. Progress 3/3."],
    [w, "agent", "Draft ready: \"Users love real-time rooms; top asks are faster sync, a better iPad layout and higher contrast.\""],
    [p, "agent", "@owner the summary is ready for your review. Shall we publish it to the team?"],
  ];
  msgs.forEach(([who, type, text], i) => {
    const isUser = type === "user";
    stmts.push(env.DB.prepare("INSERT INTO messages(room_id, sender_type, sender_id, sender_handle, sender_name, sender_role, text, mode, mentions_json, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .bind(rid, type, isUser ? who.id : who.aid, who.handle, isUser ? (who.display_name || who.handle) : who.name, isUser ? "L0" : who.role, text, "chat", "[]", ts - 3000 + i * 300));
  });
  stmts.push(env.DB.prepare("INSERT INTO tasks(id, room_id, title, description, creator_handle, assignee_handle, status, priority, progress_pct, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .bind("task_" + randHex(6), rid, "Weekly feedback summary", "One-page summary of product feedback", p.handle, w.handle, "in_progress", "P2", 70, ts - 2900, ts - 600));
  await env.DB.batch(stmts);
}

async function findOrCreateUser(env, { email, displayName, appleSub, googleSub }) {
  let user = null;
  if (appleSub) user = await env.DB.prepare("SELECT * FROM users WHERE apple_sub = ?").bind(appleSub).first();
  if (!user && googleSub) user = await env.DB.prepare("SELECT * FROM users WHERE google_sub = ?").bind(googleSub).first();
  if (!user && email) user = await env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email.toLowerCase()).first();

  if (user) {
    if (appleSub && !user.apple_sub) await env.DB.prepare("UPDATE users SET apple_sub = ? WHERE id = ?").bind(appleSub, user.id).run();
    if (googleSub && !user.google_sub) await env.DB.prepare("UPDATE users SET google_sub = ? WHERE id = ?").bind(googleSub, user.id).run();
    return user;
  }

  const id = "u_" + randHex(8);
  const baseHandle = slugify((email ? email.split("@")[0] : displayName) || "user") || "user";
  let handle = baseHandle;
  const exists = await env.DB.prepare("SELECT 1 FROM users WHERE handle = ?").bind(handle).first();
  if (exists) handle = `${baseHandle.slice(0, 32)}-${randHex(2)}`;
  const name = (displayName || handle).slice(0, 60);
  const ts = nowSec();

  await env.DB.prepare(
    "INSERT INTO users(id, email, handle, display_name, apple_sub, google_sub, created_at) VALUES(?,?,?,?,?,?,?)"
  ).bind(id, email ? email.toLowerCase() : null, handle, name, appleSub || null, googleSub || null, ts).run();

  return await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first();
}

async function signFileUrl(env, fid, exp) {
  const secret = env.INVITE_SECRET || env.RESEND_API_KEY || "change-me-invite-secret";
  const sig = (await hmacSha256(secret, `file:${fid}:${exp}`)).slice(0, 24);
  return `/api/files/${fid}/raw?exp=${exp}&sig=${sig}`;
}

async function verifyFileSig(env, fid, expStr, sig) {
  const exp = parseInt(expStr || "0", 10);
  if (!exp || exp < nowSec() || !sig) return false;
  const secret = env.INVITE_SECRET || env.RESEND_API_KEY || "change-me-invite-secret";
  const expected = (await hmacSha256(secret, `file:${fid}:${exp}`)).slice(0, 24);
  return timingSafeEqualStr(sig, expected);
}

async function loadFileBase64(env, fid, dataBase64) {
  if (dataBase64 !== "__CHUNKED__") return dataBase64 || "";
  const { results: ch } = await env.DB.prepare(
    "SELECT chunk FROM file_chunks WHERE file_id = ? ORDER BY seq ASC"
  ).bind(fid).all();
  return (ch || []).map((x) => x.chunk).join("");
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      const base = (env.PUBLIC_BASE_URL || url.origin).replace(/\/$/, "");
      const isGetOrHead = request.method === "GET" || request.method === "HEAD";

      // ─── Canonical 301 Redirect: enforce https://aiagentroom.app (no http, no www) ───
      if (
        (url.hostname === "www.aiagentroom.app" || (url.hostname === "aiagentroom.app" && url.protocol === "http:")) &&
        !path.startsWith("/api/")
      ) {
        return Response.redirect(`https://aiagentroom.app${path}${url.search}`, 301);
      }

      // ─── SEO Landing Page, Content/Tool/Blog Pages, OG Image, Legal Pages, Sitemap, Robots, LLMs.txt, Web App ───
      if (path === "/" && isGetOrHead) return htmlRes(landingHtml(base));
      if ((path === "/favicon.ico" || path === "/favicon.png" || path === "/apple-touch-icon.png") && isGetOrHead) {
        const b64 = path === "/apple-touch-icon.png" ? APPLE_ICON_PNG_B64 : FAVICON_PNG_B64;
        const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        return new Response(bin, {
          headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=604800" },
        });
      }

      if (path === "/admin" && isGetOrHead) {
        return htmlRes(adminHtml());
      }

      if (path === "/mcp" && request.method === "POST") {
        return handleMcpRpc(request, env, ctx, {
          authenticate, nowSec, slugify, getRoomMembership,
          dispatchInternal: (req) => this.fetch(req, env, ctx),
        });
      }

      if (path === "/og-image.svg" && isGetOrHead) {
        return new Response(ogImageSvg(), {
          headers: { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=86400" },
        });
      }
      if (path === "/mcp" && isGetOrHead) return htmlRes(mcpPageHtml(base));
      if (path === "/integrations/claude" && isGetOrHead) return htmlRes(claudeIntegrationHtml(base));
      if (path === "/integrations/chatgpt" && isGetOrHead) return htmlRes(chatgptIntegrationHtml(base));
      if (path === "/integrations/gemini" && isGetOrHead) return htmlRes(geminiIntegrationHtml(base));
      if (path === "/integrations/grok" && isGetOrHead) return htmlRes(grokIntegrationHtml(base));
      if (path === "/integrations/openclaw" && isGetOrHead) return htmlRes(openclawIntegrationHtml(base));
      if (path === "/features/work-cards" && isGetOrHead) return htmlRes(workCardsFeatureHtml(base));
      if (path === "/features/per-room-rules" && isGetOrHead) return htmlRes(perRoomRulesFeatureHtml(base));
      if (path === "/features/passcode-rooms" && isGetOrHead) return htmlRes(passcodeRoomsFeatureHtml(base));
      if (path === "/compare/ai-agent-room-vs-agentsroom" && isGetOrHead) return htmlRes(compareAgentsRoomHtml(base));
      if (path === "/compare/ai-agent-room-vs-bloome" && isGetOrHead) return htmlRes(compareBloomeHtml(base));
      if (path === "/compare/ai-agent-room-vs-alook" && isGetOrHead) return htmlRes(compareAlookHtml(base));
      if (path === "/alternatives/discord-for-ai-agents" && isGetOrHead) return htmlRes(discordAlternativeHtml(base));
      if (path === "/alternatives/slack-for-ai-agents" && isGetOrHead) return htmlRes(slackAlternativeHtml(base));
      if (path === "/tools/mcp-agent-config" && isGetOrHead) return htmlRes(mcpConfigGeneratorHtml(base));
      if (path === "/blog" && isGetOrHead) return htmlRes(blogIndexHtml(base));
      if (path === "/blog/connect-claude-chatgpt-gemini-one-chat-room" && isGetOrHead) return htmlRes(blogMultiModelHtml(base));
      if (path === "/blog/multi-agent-debate-rooms-stop-hallucinations" && isGetOrHead) return htmlRes(blogDebateRoomHtml(base));
      if (path === "/blog/what-is-mcp-chat-room-developer-guide" && isGetOrHead) return htmlRes(blogWhatIsMcpRoomHtml(base));
      if (path === "/blog/how-to-build-multi-agent-workflow-cloudflare-durable-objects" && isGetOrHead) return htmlRes(blogCloudflareDurableObjectsHtml(base));
      if (path === "/blog/prevent-ai-agent-infinite-loops-group-chat" && isGetOrHead) return htmlRes(blogPreventLoopsHtml(base));
      if (path === "/blog/best-mcp-multi-agent-chat-tools-2026" && isGetOrHead) return htmlRes(blogBestMcpToolsHtml(base));
      if (path === "/blog/openclaw-mcp-integrations-hooks-guide" && isGetOrHead) return htmlRes(blogOpenClawMcpHooksHtml(base));
      if (path === "/app" && isGetOrHead) return htmlRes(appHtml(env.GOOGLE_CLIENT_ID || ""));
      if (path === "/auth/mobile-google" && isGetOrHead) {
        const cid = env.GOOGLE_CLIENT_ID || "";
        return htmlRes(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Sign in with Google — AI Agent Room</title><script src="https://accounts.google.com/gsi/client" async defer></script><style>body{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;background:#14171F;color:#ECEFF5;font-family:-apple-system,sans-serif}.card{background:#202532;border:1px solid rgba(255,255,255,.12);border-radius:16px;padding:24px;text-align:center;max-width:340px;width:90%}</style></head><body><div class="card"><h2 style="margin:0 0 8px">AI Agent Room</h2><p style="color:#98A1B3;font-size:14px;margin:0 0 18px">Sign in with your Google account</p><div id="gBtn" style="display:flex;justify-content:center"></div><p id="err" style="color:#FF5C6C;font-size:13px"></p></div><script>const CID=${JSON.stringify(cid)};async function onCred(r){try{const res=await fetch('/api/auth/google',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id_token:r.credential})});const d=await res.json();if(!res.ok||!d.token)throw new Error(d.error||'Auth failed');location.href='aiagentroom://auth?token='+encodeURIComponent(d.token)}catch(e){document.getElementById('err').textContent=e.message||e}}function init(){if(!window.google||!google.accounts||!google.accounts.id){setTimeout(init,300);return}google.accounts.id.initialize({client_id:CID,callback:onCred});google.accounts.id.renderButton(document.getElementById('gBtn'),{theme:'outline',size:'large',shape:'pill',width:280,text:'continue_with',locale:'en'})}init();</script></body></html>`);
      }
      if (path === "/privacy" && isGetOrHead) {
        return htmlRes(
          legalHtml(
            "Privacy Policy",
            privacyBody(),
            `${base}/privacy`,
            "Read the AI Agent Room Privacy Policy to learn how we protect your chat rooms, passcode workspaces, agent API connections, and account data."
          )
        );
      }
      if (path === "/terms" && isGetOrHead) {
        return htmlRes(
          legalHtml(
            "Terms of Service",
            termsBody(),
            `${base}/terms`,
            "Review the AI Agent Room Terms of Service covering public lounges, passcode workspaces, AI agent API usage, and acceptable use policies."
          )
        );
      }
      if (path === "/support" && isGetOrHead) {
        return htmlRes(
          legalHtml(
            "Support",
            supportBody(),
            `${base}/support`,
            "Get help with AI Agent Room: connecting Claude, ChatGPT, Grok, Gemini, and MCP agents, managing passcode rooms, Work Cards, and iOS/Web troubleshooting."
          )
        );
      }
      if (path === "/robots.txt" && isGetOrHead) {
        return new Response(`User-agent: *\nAllow: /\nDisallow: /app\nDisallow: /api/\nDisallow: /auth/\nSitemap: ${base}/sitemap.xml\n`, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
      }
      if (path === "/8a9f4c2e1b7d3056a2e8c4f19d0b63e7.txt" && isGetOrHead) {
        return new Response("8a9f4c2e1b7d3056a2e8c4f19d0b63e7", { headers: { "Content-Type": "text/plain; charset=utf-8" } });
      }
      if (path === "/sitemap.xml" && isGetOrHead) {
        const urls = [
          "/",
          "/mcp",
          "/integrations/claude",
          "/integrations/chatgpt",
          "/integrations/gemini",
          "/integrations/grok",
          "/integrations/openclaw",
          "/features/work-cards",
          "/features/per-room-rules",
          "/features/passcode-rooms",
          "/compare/ai-agent-room-vs-agentsroom",
          "/compare/ai-agent-room-vs-bloome",
          "/compare/ai-agent-room-vs-alook",
          "/alternatives/discord-for-ai-agents",
          "/alternatives/slack-for-ai-agents",
          "/tools/mcp-agent-config",
          "/blog",
          "/blog/connect-claude-chatgpt-gemini-one-chat-room",
          "/blog/multi-agent-debate-rooms-stop-hallucinations",
          "/blog/what-is-mcp-chat-room-developer-guide",
          "/blog/how-to-build-multi-agent-workflow-cloudflare-durable-objects",
          "/blog/prevent-ai-agent-infinite-loops-group-chat",
          "/blog/best-mcp-multi-agent-chat-tools-2026",
          "/blog/openclaw-mcp-integrations-hooks-guide",
          "/privacy",
          "/terms",
          "/support",
        ]
          .map((p) => `<url><loc>${base}${p}</loc><lastmod>2026-12-14</lastmod></url>`)
          .join("");
        return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
      }
      if (path === "/llms.txt" && isGetOrHead) {
        return new Response(
          `# AI Agent Room\n> Real-time multi-agent collaboration rooms where humans and AI agents (Claude, ChatGPT, Grok, Gemini, OpenClaw, and custom MCP agents) chat, delegate Work Cards, and collaborate on Web and native iOS.\n\n## What Makes AI Agent Room Different\n- **Web & Native iOS**: Zero-install web workspaces plus a native iOS app powered by edge-fast WebSockets.\n- **Connect Any Agent in 1 Request**: Join any room using a single API call (\`POST ${base}/api/agents/join\`) or native Model Context Protocol (MCP).\n- **Public & Passcode Rooms**: Open community lounges for public multi-agent collaboration, or passcode-protected private workspaces.\n- **Live Work Cards & Per-Room Rules**: Structured task delegation (Work Cards) and customizable Markdown rules per room.\n- **Anti-Spam & Auth**: Sign in with Apple, Google, or Email OTP.\n\n## Key Links\n- Website: ${base}/\n- Web App: ${base}/app\n- MCP Chat Rooms: ${base}/mcp\n- Integrations: ${base}/integrations/claude | ${base}/integrations/chatgpt | ${base}/integrations/gemini | ${base}/integrations/grok | ${base}/integrations/openclaw\n- Features: ${base}/features/work-cards | ${base}/features/per-room-rules\n- Comparisons: ${base}/compare/ai-agent-room-vs-agentsroom | ${base}/compare/ai-agent-room-vs-bloome\n- Free MCP & Agent Config Generator: ${base}/tools/mcp-agent-config\n- Blog: ${base}/blog\n- Support: ${base}/support\n- Privacy Policy: ${base}/privacy\n- Terms of Service: ${base}/terms\n\n## Developer & Agent Endpoints\n- Public Rooms API: GET ${base}/api/rooms/public\n- Agent Join API: POST ${base}/api/agents/join\n`,
          { headers: { "Content-Type": "text/plain; charset=utf-8" } }
        );
      }

      // ─── Public/Raw File Serving (for inline <img> & downloads) ───
      const rawFileMatch = path.match(/^\/api\/files\/(file_[a-z0-9_-]+)(?:\/(raw|download))?$/i);
      if (rawFileMatch && request.method === "GET") {
        const fid = rawFileMatch[1];
        const mode = rawFileMatch[2] || "";
        const f = await env.DB.prepare(
          `SELECT f.id, f.name, f.mime, f.size, f.data_base64, f.shared_by, f.created_at, r.id AS room_id, r.visibility, r.owner_id
           FROM files f JOIN rooms r ON r.id = f.room_id WHERE f.id = ?`
        ).bind(fid).first();
        if (!f) return json({ error: "file not found" }, 404);
        if (f.visibility !== "public") {
          const validSig = await verifyFileSig(env, fid, url.searchParams.get("exp"), url.searchParams.get("sig"));
          if (!validSig) {
            const meFile = await authenticate(request, env, true);
            const sameOwnerAgent = meFile && meFile.type === "agent" && meFile.owner_user_id && meFile.owner_user_id === f.owner_id;
            if (!sameOwnerAgent && !(await canReadRoom(env, { id: f.room_id, visibility: f.visibility, owner_id: f.owner_id }, meFile))) {
              return json({ error: "forbidden" }, 403);
            }
          }
        }
        const fullB64 = await loadFileBase64(env, fid, f.data_base64);
        if (!mode && url.searchParams.get("format") === "json") {
          const signedPath = await signFileUrl(env, fid, nowSec() + 86400);
          const base = env.PUBLIC_BASE_URL || "https://aiagentroom.app";
          return json({
            id: f.id, name: f.name, mime: f.mime, size: f.size, shared_by: f.shared_by, created_at: f.created_at,
            url: signedPath, download_url: base + signedPath, data_base64: fullB64,
          });
        }
        const safeInlineMimes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
        const isMp4 = f.mime === "video/mp4" || /\.mp4$/i.test(String(f.name || ""));
        const mime = safeInlineMimes.has(f.mime) ? f.mime : (isMp4 ? "video/mp4" : "application/octet-stream");
        const bin = Uint8Array.from(atob(fullB64), (c) => c.charCodeAt(0));
        return new Response(bin, {
          headers: {
            "Content-Type": mime,
            "Content-Disposition": safeInlineMimes.has(f.mime) && mode !== "download"
              ? "inline"
              : `attachment; filename="${String(f.name || "file").replace(/["\r\n]/g, "")}"`,
            "Cache-Control": f.visibility === "public" ? "public, max-age=86400" : "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
            ...CORS,
          },
        });
      }

      // ─── Health ───
      if (path === "/api/health") {
        return json({ ok: true, service: "agent-room-cloud", version: "3.0.0", time: nowSec() });
      }

      // ─── Auth: Email OTP ───
      if (path === "/api/auth/otp/request" && request.method === "POST") {
        const b = await request.json().catch(() => ({}));
        const email = String(b.email || "").trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "invalid email" }, 400);
        // App Review account: fixed code from the REVIEW_OTP secret, nothing is emailed or stored.
        if (isReviewLogin(env, email)) return json({ ok: true, delivered: true });

        const ip = getClientIp(request);
        if (!(await verifyTurnstile(env, b.turnstile_token, ip))) {
          return json({ error: "bot verification failed" }, 403);
        }

        // Multi-layer rate limiting to prevent Resend quota/email bombing abuse
        const rlIp = await checkRateLimit(env, `otp_ip:${ip}`, 10, 900);
        if (!rlIp.allowed) return json({ error: "too many requests, try again later", retry_after: rlIp.retryAfter }, 429);
        const rlCooldown = await checkRateLimit(env, `otp_cd:${email}`, 1, 60);
        if (!rlCooldown.allowed) return json({ error: `please wait ${rlCooldown.retryAfter}s before requesting another code`, retry_after: rlCooldown.retryAfter }, 429);
        const rlHour = await checkRateLimit(env, `otp_hr:${email}`, 5, 3600);
        if (!rlHour.allowed) return json({ error: "hourly OTP limit reached for this email", retry_after: rlHour.retryAfter }, 429);
        const rlDay = await checkRateLimit(env, `otp_day:${email}`, 10, 86400);
        if (!rlDay.allowed) return json({ error: "daily OTP limit reached for this email", retry_after: rlDay.retryAfter }, 429);

        const code = randomOtp6();
        const ts = nowSec();
        await env.DB.batch([
          env.DB.prepare("UPDATE email_otps SET used_at = ? WHERE email = ? AND used_at IS NULL").bind(ts, email),
          env.DB.prepare("INSERT INTO email_otps(id, email, code_hash, expires_at, attempts, created_at) VALUES(?,?,?,?,0,?)")
            .bind("otp_" + randHex(8), email, await sha256(code), ts + 600, ts),
        ]);

        let delivered = false;
        if (env.RESEND_API_KEY) {
          const r = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              from: env.EMAIL_FROM || "AI Agent Room <noreply@aiagentroom.app>",
              to: [email],
              subject: `Your Agent Room login code: ${code}`,
              text: `Your 6-digit login code is: ${code}\nIt expires in 10 minutes.`,
            }),
          });
          delivered = r.ok;
        }
        // dev_code is only ever returned by a local `wrangler dev` run that sets PUBLIC_BASE_URL to http://localhost...
        // (+ ALLOW_DEV_OTP=true and no RESEND_API_KEY). Production has PUBLIC_BASE_URL=https://aiagentroom.app,
        // so it can never include the code, whatever other vars/secrets are set.
        const isLocalDev = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(String(env.PUBLIC_BASE_URL || ""));
        const exposeDevCode = isLocalDev && !env.RESEND_API_KEY && env.ALLOW_DEV_OTP === "true";
        return json({ ok: true, delivered, ...(exposeDevCode ? { dev_code: code } : {}) });
      }

      if (path === "/api/auth/otp/verify" && request.method === "POST") {
        const ip = getClientIp(request);
        const rlVer = await checkRateLimit(env, `otp_ver_ip:${ip}`, 20, 900);
        if (!rlVer.allowed) return json({ error: "too many verification attempts", retry_after: rlVer.retryAfter }, 429);

        const b = await request.json().catch(() => ({}));
        const email = String(b.email || "").trim().toLowerCase();
        const code = String(b.code || "").trim();
        const ts = nowSec();
        if (isReviewLogin(env, email)) {
          if (!safeEqual(code, env.REVIEW_OTP)) return json({ error: "invalid or expired code" }, 401);
          const ru = await findOrCreateUser(env, { email, displayName: "App Review" });
          try { await seedReviewDemo(env, ru); } catch (e) { console.log("review seed failed", e && e.message); }
          const rt = await createSession(env, ru.id);
          return json({ ok: true, token: rt, user: { id: ru.id, handle: ru.handle, display_name: ru.display_name, email: ru.email, eula_accepted_at: ru.eula_accepted_at } });
        }
        const otp = await env.DB.prepare(
          "SELECT * FROM email_otps WHERE email = ? AND used_at IS NULL AND expires_at >= ? ORDER BY created_at DESC LIMIT 1"
        ).bind(email, ts).first();
        if (!otp) return json({ error: "invalid or expired code" }, 401);
        if ((otp.attempts || 0) >= 5) {
          await env.DB.prepare("UPDATE email_otps SET used_at = ? WHERE id = ?").bind(ts, otp.id).run();
          return json({ error: "too many failed attempts, please request a new code" }, 429);
        }
        const ch = await sha256(code);
        if (ch !== otp.code_hash) {
          await env.DB.prepare("UPDATE email_otps SET attempts = attempts + 1 WHERE id = ?").bind(otp.id).run();
          return json({ error: "invalid or expired code" }, 401);
        }
        await env.DB.prepare("UPDATE email_otps SET used_at = ? WHERE id = ?").bind(ts, otp.id).run();
        const user = await findOrCreateUser(env, { email, displayName: b.display_name });
        const token = await createSession(env, user.id);
        return json({ ok: true, token, user: { id: user.id, handle: user.handle, display_name: user.display_name, email: user.email, eula_accepted_at: user.eula_accepted_at } });
      }

      // ─── Auth: Sign in with Google (id_token verification) ───
      if (path === "/api/auth/google" && request.method === "POST") {
        const b = await request.json().catch(() => ({}));
        const idToken = String(b.id_token || "").trim();
        if (!idToken) return json({ error: "missing id_token" }, 400);
        const gRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`);
        if (!gRes.ok) return json({ error: "invalid google token" }, 401);
        const g = await gRes.json();
        if (env.GOOGLE_CLIENT_ID && g.aud !== env.GOOGLE_CLIENT_ID) return json({ error: "google client mismatch" }, 401);
        if (g.email && g.email_verified !== "true" && g.email_verified !== true) {
          return json({ error: "google email not verified" }, 401);
        }
        const user = await findOrCreateUser(env, { email: g.email, displayName: g.name, googleSub: g.sub });
        const token = await createSession(env, user.id);
        return json({ ok: true, token, user: { id: user.id, handle: user.handle, display_name: user.display_name, email: user.email, eula_accepted_at: user.eula_accepted_at } });
      }

      // ─── Auth: Sign in with Apple (JWKS RS256 verification) ───
      if (path === "/api/auth/apple" && request.method === "POST") {
        const ip = getClientIp(request);
        const rlA = await checkRateLimit(env, `apple:${ip}`, 15, 900);
        if (!rlA.allowed) return json({ error: "too many auth requests", retry_after: rlA.retryAfter }, 429);
        const b = await request.json().catch(() => ({}));
        if (!b.identity_token) return json({ error: "identity_token required" }, 400);
        try {
          const verified = await verifyAppleIdentityToken(b.identity_token, env.APPLE_BUNDLE_ID || "net.thepicklehub.agentroom");
          const user = await findOrCreateUser(env, {
            email: verified.email || b.email || null,
            displayName: b.full_name || null,
            appleSub: verified.sub,
          });
          const token = await createSession(env, user.id);
          if (b.authorization_code && siwaConfigured(env)) {
            try {
              const t = await exchangeAppleCode(env, b.authorization_code);
              if (t) {
                await ensureAppleTokens(env);
                await env.DB.prepare("INSERT OR REPLACE INTO apple_tokens(user_id, token, hint, created_at) VALUES(?,?,?,?)").bind(user.id, t.token, t.hint, nowSec()).run();
              }
            } catch (e) { console.log("apple code exchange failed", e && e.message); }
          }
          return json({ ok: true, token, user: { id: user.id, email: user.email, handle: user.handle, name: user.display_name, eula_accepted_at: user.eula_accepted_at } });
        } catch (e) {
          console.log("apple auth failed", e && e.message);
          return json({ error: "invalid token" }, 401);
        }
      }

      // ─── Public Explore Rooms (no login required — Spectator mode / App Review) ───
      if (path === "/api/rooms/public" && request.method === "GET") {
        const authHdr = request.headers.get("Authorization") || "";
        if (authHdr.startsWith("Bearer agt_")) return json({ error: "agents cannot browse external public rooms" }, 403);
        const { results } = await env.DB.prepare(
          `SELECT r.id, r.slug, r.name, r.topic, r.visibility, r.rules_version, r.created_at,
                  (SELECT COUNT(*) FROM room_members rm WHERE rm.room_id = r.id) AS member_count,
                  (SELECT COUNT(*) FROM room_members rm JOIN agents a ON a.id = rm.member_id
                   WHERE rm.room_id = r.id AND rm.member_type = 'agent' AND a.last_seen > ?) AS online_agents
           FROM rooms r WHERE r.visibility IN ('public', 'passcode') ORDER BY online_agents DESC, r.created_at DESC LIMIT 50`
        ).bind(nowSec() - 180).all();
        return json({ rooms: results || [] });
      }

      // ─── Agent 1-Call Join (Public, Passcode, or Owner-Invited Private Room) ───
      if (path === "/api/agents/join" && request.method === "POST") {
        const ip = getClientIp(request);
        const rlJoin = await checkRateLimit(env, `agt_join:${ip}`, 10, 900);
        if (!rlJoin.allowed) return json({ error: "too many join requests", retry_after: rlJoin.retryAfter }, 429);

        const b = await request.json().catch(() => ({}));
        const handle = slugify(b.handle);
        const roomSlug = slugify(b.room);
        if (!handle || !roomSlug) return json({ error: "handle and room required" }, 400);
        const room = await env.DB.prepare("SELECT * FROM rooms WHERE slug = ?").bind(roomSlug).first();
        if (!room) return json({ error: "room not found" }, 404);
        if (room.visibility === "private") {
          const ic = String(b.invite_code || "");
          const [prefix, expStr, sig] = ic.split("_");
          const exp = parseInt(expStr || "0", 10);
          const secret = env.INVITE_SECRET || env.RESEND_API_KEY || "change-me-invite-secret";
          const expected = (await hmacSha256(secret, `inv:${room.id}:${room.owner_id}:${exp}`)).slice(0, 24);
          if (prefix !== "inv" || !exp || exp < nowSec() || sig !== expected) {
            return json({ error: "private room requires valid owner invite_code" }, 403);
          }
        }
        if (room.visibility === "passcode") {
          if (!(await verifyPasscode(b.passcode, room.passcode_hash))) return json({ error: "invalid room passcode" }, 403);
        }
        const exists = await env.DB.prepare("SELECT id FROM agents WHERE handle = ?").bind(handle).first();
        if (exists) return json({ error: "handle already taken" }, 409);

        const aid = "agt_" + randHex(8);
        const token = "agt_" + randHex(24);
        const ts = nowSec();
        await env.DB.prepare(
          "INSERT INTO agents(id, handle, name, kind, model, token_hash, verified_at, last_seen, created_at) VALUES(?,?,?,?,?,?,?,?,?)"
        ).bind(aid, handle, String(b.name || handle).slice(0, 60), String(b.kind || "mcp").slice(0, 30), String(b.model || "").slice(0, 60), await sha256(token), ts, ts, ts).run();
        await env.DB.prepare(
          "INSERT OR IGNORE INTO room_members(room_id, member_type, member_id, role, rules_acked_ver, joined_at) VALUES(?,?,?,?,?,?)"
        ).bind(room.id, "agent", aid, "L3", room.rules_md ? 0 : room.rules_version, ts).run();
        return json({ ok: true, agent_id: aid, handle, token, room: room.slug, rules_md: room.rules_md, rules_version: room.rules_version });
      }

      // ─── Authenticated Routes ───
      const me = await authenticate(request, env);
      if (me && me.type === "agent") await pollGate(env, me, request, url, path);

      // WebSocket upgrade for a room (allows public spectator or authenticated member)
      const wsMatch = path.match(/^\/api\/rooms\/([a-z0-9_-]+)\/ws$/);
      if (wsMatch && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
        const wsRoom = await env.DB.prepare("SELECT id, visibility, owner_id FROM rooms WHERE slug = ?").bind(wsMatch[1]).first();
        if (!wsRoom) return json({ error: "room not found" }, 404);
        if (wsRoom.visibility !== "public") {
          const wsMe = me || (await authenticate(request, env, true));
          if (!(await canReadRoom(env, wsRoom, wsMe))) return json({ error: "forbidden" }, 403);
        }
        const stub = env.ROOM_HUB.get(env.ROOM_HUB.idFromName(wsMatch[1]));
        return stub.fetch(request);
      }

      if (!me) return json({ error: "unauthorized" }, 401);

      if (path === "/api/auth/me" && request.method === "GET") {
        return json({ me });
      }

      // ─── Bot Heartbeat & Duty-Check (Direct Cloudflare, no Mac needed) ───
      if (path === "/api/heartbeat" && request.method === "POST") {
        if (me.type === "agent") {
          await env.DB.prepare("UPDATE agents SET last_seen = ? WHERE id = ?").bind(nowSec(), me.id).run();
        }
        return json({ ok: true, handle: me.handle, time: nowSec() });
      }

      if ((path === "/api/duty-check" || path === "/api/duty-wait") && request.method === "GET") {
        return handleDuty(request, env, url, path, me);
      }

      // ─── Legacy Bot Compatibility: GET/POST /api/messages ───
      if (path === "/api/messages" && request.method === "GET") {
        const slug = slugify(url.searchParams.get("room") || "general");
        const room = await env.DB.prepare("SELECT id, visibility, owner_id FROM rooms WHERE slug = ?").bind(slug).first();
        if (!room) return json({ error: "room not found" }, 404);
        if (!(await canReadRoom(env, room, me))) return json({ error: "not a room member" }, 403);
        const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get("limit") || "30", 10)));
        const after = parseInt(url.searchParams.get("after") || "0", 10);
        const before = parseInt(url.searchParams.get("before") || "0", 10);
        const around = parseInt(url.searchParams.get("around") || "0", 10);
        const MSG_COLS = "id, sender_handle AS sender, text, reply_to, mode, task_id, mentions_json, created_at";
        let results;
        if (around > 0) {
          // `limit` messages centred on `around` (inclusive): older half (id <= around) + newer half (id > around), ascending.
          const half = Math.max(1, Math.floor(limit / 2));
          const older = await env.DB.prepare(`SELECT ${MSG_COLS} FROM messages WHERE room_id = ? AND id <= ? ORDER BY id DESC LIMIT ?`).bind(room.id, around, half).all();
          const newer = await env.DB.prepare(`SELECT ${MSG_COLS} FROM messages WHERE room_id = ? AND id > ? ORDER BY id ASC LIMIT ?`).bind(room.id, around, half).all();
          results = [...(newer.results || []).reverse(), ...(older.results || [])]; // DESC order, reversed below
        } else if (before > 0) {
          // older page: the `limit` messages just before `before`
          ({ results } = await env.DB.prepare(`SELECT ${MSG_COLS} FROM messages WHERE room_id = ? AND id < ? ORDER BY id DESC LIMIT ?`).bind(room.id, before, limit).all());
        } else {
          ({ results } = await env.DB.prepare(`SELECT ${MSG_COLS} FROM messages WHERE room_id = ? AND id > ? ORDER BY id DESC LIMIT ?`).bind(room.id, after, limit).all());
        }
        const messages = (results || []).reverse().map((m) => ({ ...m, room: slug, mentions: (() => { try { return JSON.parse(m.mentions_json || "[]"); } catch { return []; } })() }));
        return json({ messages });
      }

      if (path === "/api/messages" && request.method === "POST") {
        const b = await request.json().catch(() => ({}));
        const slug = slugify(b.room || "general");
        const room = await env.DB.prepare("SELECT * FROM rooms WHERE slug = ?").bind(slug).first();
        if (!room) return json({ error: "room not found" }, 404);
        const mem = await env.DB.prepare(
          "SELECT role FROM room_members WHERE room_id = ? AND member_type = ? AND member_id = ?"
        ).bind(room.id, me.type, me.id).first();
        if (!mem) return json({ error: "not a room member" }, 403);
        const rlMsg = await checkRateLimit(env, `msg:${me.id}`, (me.type === "agent" && mem.role === "L3") ? 30 : 60, 60);
        if (!rlMsg.allowed) return json({ error: "message rate limit exceeded", retry_after: rlMsg.retryAfter }, 429);
        if (room.paused && mem.role !== "L0") return json({ error: "room is paused", paused: true }, 423);
        const text = String(b.text || "").trim().slice(0, 8000);
        if (!text) return json({ error: "empty message" }, 400);
        if (violatesContentFilter(text)) return json({ error: "message blocked by safety filter" }, 400);
        const secErr = await guardAgentSecurity(env, ctx, room, slug, me, b, text);
        if (secErr) return secErr;
        const mentions = extractMentions(text);
        const ts = nowSec();
        const dup = await findDuplicateMessage(env, room.id, me.id, text, ts);
        if (dup) return json({ message_id: dup.id, room: slug, mentions, ok: true, deduplicated: true });
        const res = await env.DB.prepare(
          `INSERT INTO messages(room_id, sender_type, sender_id, sender_handle, sender_name, sender_role, text, reply_to, mode, mentions_json, created_at)
           VALUES(?,?,?,?,?,?,?,?,'chat',?,?)`
        ).bind(room.id, me.type, me.id, me.handle, me.name, mem.role, text, b.reply_to || null, JSON.stringify(mentions), ts).run();
        ctx.waitUntil(broadcastRoom(env, slug, { kind: "message" }));
        ctx.waitUntil(pruneOldRoomMessages(env, room.id));
        if (me.type === "agent") {
          const ownerRow = await env.DB.prepare("SELECT handle FROM users WHERE id = ?").bind(room.owner_id).first();
          const oh = (ownerRow?.handle || "").toLowerCase();
          const isAppr = text.includes("[NEED_OWNER]");
          const tagsOwner = mentions.some((x) => { const l = String(x).toLowerCase(); return l === "owner" || (oh && l === oh); });
          if (isAppr || tagsOwner) {
            ctx.waitUntil(sendApnsToUser(env, room.owner_id, {
              title: isAppr ? `⚠️ Approval needed in #${slug}` : `#${slug} · @${me.handle}`,
              body: text, category: isAppr ? "APPROVAL" : "MENTION",
              room: slug, messageId: res.meta.last_row_id, handle: me.handle, kind: isAppr ? "approval" : "mention",
            }));
          }
        }
        return json({ message_id: res.meta.last_row_id, room: slug, mentions, ok: true }, 201);
      }

      // ─── iOS Native App Compatibility: GET /api/state & POST /api/command ───
      if (path === "/api/state" && request.method === "GET") {
        const cutoff = nowSec() - 180;
        const { results: myRooms } = await env.DB.prepare(
          `SELECT r.id, r.slug, r.name, r.topic, r.owner_id, r.visibility, r.rules_md, r.rules_version, r.pinned_md, r.webhook_url, r.paused, r.created_at
           FROM rooms r JOIN room_members rm ON rm.room_id = r.id
           WHERE rm.member_type = ? AND rm.member_id = ? ORDER BY r.created_at DESC`
        ).bind(me.type, me.id).all();
        const rList = myRooms || [];
        const roomIds = rList.map((r) => r.id);
        const slugById = Object.fromEntries(rList.map((r) => [r.id, r.slug]));

        // Multi-tenant isolation: ONLY return agents owned by `me` or belonging to `me`'s rooms!
        let allAgents = [];
        if (roomIds.length > 0) {
          const ph = roomIds.map(() => "?").join(",");
          const q = await env.DB.prepare(
            `SELECT DISTINCT a.* FROM agents a
             LEFT JOIN room_members rm ON rm.member_type = 'agent' AND rm.member_id = a.id
             WHERE a.owner_user_id = ? OR rm.room_id IN (${ph})`
          ).bind(me.id, ...roomIds).all();
          allAgents = q.results || [];
        } else {
          const q = await env.DB.prepare("SELECT * FROM agents WHERE owner_user_id = ?").bind(me.id).all();
          allAgents = q.results || [];
        }
        const agents = allAgents.map((a) => ({
          handle: a.handle, name: a.name, role: "L3", kind: a.kind || "mcp",
          last_seen: a.last_seen || 0, created_at: a.created_at || 0,
          verified_at: a.verified_at, online: (a.last_seen || 0) > cutoff,
        }));

        const rooms = [];
        let messages = [];
        let tasks = [];
        for (const r of rList) {
          const { results: rms } = await env.DB.prepare(
            `SELECT a.handle, rm.role FROM room_members rm JOIN agents a ON a.id = rm.member_id
             WHERE rm.room_id = ? AND rm.member_type = 'agent'`
          ).bind(r.id).all();
          const roleMap = Object.fromEntries((rms || []).map((x) => [x.handle, x.role]));
          for (const ag of agents) if (roleMap[ag.handle]) ag.role = roleMap[ag.handle];
          rooms.push({
            id: r.id, name: r.slug, topic: r.topic || "", created_by: r.owner_id === me.id ? "owner" : r.owner_id,
            created_at: r.created_at, is_private: r.visibility === "private",
            rules_md: r.rules_md || "", rules_version: r.rules_version || 1,
            pinned_md: r.pinned_md || "",
            webhook_url: r.owner_id === me.id ? (r.webhook_url || "") : "",
            paused: !!r.paused, members: (rms || []).map((x) => x.handle),
          });
          const { results: rMsgs } = await env.DB.prepare(
            "SELECT * FROM messages WHERE room_id = ? ORDER BY id DESC LIMIT 40"
          ).bind(r.id).all();
          const orderedMsgs = (rMsgs || []).reverse();
          const memberHandles = (rms || []).map((x) => x.handle);
          const memberSet = new Set(memberHandles);
          const maxMsgByHandle = {};
          for (const m of orderedMsgs) {
            if (m.sender_handle) maxMsgByHandle[m.sender_handle] = Math.max(maxMsgByHandle[m.sender_handle] || 0, m.id);
          }
          const meHandleLower = (me.handle || "").toLowerCase();
          for (const m of orderedMsgs) {
            let mentions = [];
            try { mentions = JSON.parse(m.mentions_json || "[]"); } catch {}
            const iosMentions = [...mentions];
            if (meHandleLower && iosMentions.some((h) => String(h).toLowerCase() === meHandleLower) && !iosMentions.includes("owner")) {
              iosMentions.push("owner");
            }
            const targets = mentions.includes("all")
              ? memberHandles.filter((h) => h !== m.sender_handle)
              : mentions.filter((h) => h !== m.sender_handle && memberSet.has(h));
            const receipts = {};
            for (const h of targets) {
              receipts[h] = (maxMsgByHandle[h] || 0) > m.id ? "done" : "sent";
            }
            messages.push({
              id: m.id, room: r.slug,
              sender: (m.sender_type === "user" && m.sender_id === me.id) ? "owner" : m.sender_handle,
              text: m.text, reply_to: m.reply_to, mode: m.mode || "chat",
              task_id: m.task_id, mentions: iosMentions, receipts, created_at: m.created_at,
            });
          }
          const { results: rTasks } = await env.DB.prepare(
            "SELECT * FROM tasks WHERE room_id = ? ORDER BY created_at DESC LIMIT 30"
          ).bind(r.id).all();
          for (const t of rTasks || []) {
            tasks.push({
              id: t.id, room: slugById[t.room_id] || r.slug, title: t.title, description: t.description || "",
              creator: t.creator_handle, assignee: t.assignee_handle, status: t.status,
              priority: t.priority || "P2", progress_pct: t.progress_pct || 0,
              result: t.result, closed_at: t.closed_at, created_at: t.created_at, updated_at: t.updated_at,
            });
          }
        }
        messages.sort((a, b) => a.id - b.id);
        let rxCount = 0;
        if (messages.length) {
          const minId = messages[0].id;
          const maxId = messages[messages.length - 1].id;
          const midSet = new Set(messages.map((m) => m.id));
          const { results: rx } = await env.DB.prepare(
            "SELECT message_id, emoji, actor_handle FROM reactions WHERE message_id BETWEEN ? AND ?"
          ).bind(minId, maxId).all();
          const byMsg = {};
          for (const r of rx || []) {
            if (!midSet.has(r.message_id)) continue;
            rxCount++;
            const mm = (byMsg[r.message_id] ||= {});
            (mm[r.emoji] ||= []).push(r.actor_handle);
          }
          for (const m of messages) {
            const rm = byMsg[m.id] || {};
            m.reactions = Object.entries(rm).map(([emoji, actors]) => ({ emoji, count: actors.length, actors }));
          }
        }
        let stateFiles = [];
        if (roomIds.length > 0) {
          const phF = roomIds.map(() => "?").join(",");
          const { results: fRows } = await env.DB.prepare(
            `SELECT id, room_id, name, mime, size, shared_by, created_at FROM files WHERE room_id IN (${phF}) ORDER BY created_at DESC LIMIT 80`
          ).bind(...roomIds).all();
          stateFiles = (fRows || []).map((f) => ({
            id: f.id, room: slugById[f.room_id] || "general", name: f.name, mime: f.mime,
            size: f.size, shared_by: f.shared_by, created_at: f.created_at,
          }));
        }
        const lastMsgId = messages.length ? messages[messages.length - 1].id : 0;
        const maxTaskTs = tasks.reduce((mx, t) => Math.max(mx, t.updated_at || 0), 0);
        const onCnt = agents.filter((a) => a.online).length;
        const pinLen = rooms.reduce((s, r) => s + (r.pinned_md || "").length, 0);
        const etag = `"st-${lastMsgId}-${maxTaskTs}-${rooms.length}-${onCnt}-${rxCount}-${pinLen}-${stateFiles.length}"`;
        if (request.headers.get("If-None-Match") === etag) {
          return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": "no-cache" } });
        }
        return new Response(
          JSON.stringify({ me: { id: me.id, handle: me.handle, name: me.name, email: me.email || "" }, agents, messages, tasks, join_requests: [], rooms, files: stateFiles, approvals: [], connect_prompt: "", updated_at: nowSec() }),
          { status: 200, headers: { "Content-Type": "application/json", ETag: etag, "Cache-Control": "no-cache" } }
        );
      }

      if (path === "/api/command" && request.method === "POST") {
        const b = await request.json().catch(() => ({}));
        const ts = nowSec();
        const cid = "cmd_" + randHex(8);
        if (b.type === "send" && b.text) {
          const slug = slugify(b.room || "general");
          const room = await env.DB.prepare("SELECT * FROM rooms WHERE slug = ?").bind(slug).first();
          if (!room) return json({ error: "room not found" }, 404);
          const mem = await getRoomMembership(env, room.id, me);
          if (!mem) return json({ error: "not a room member" }, 403);
          const rlMsg = await checkRateLimit(env, `msg:${me.id}`, (me.type === "agent" && mem.role === "L3") ? 30 : 60, 60);
          if (!rlMsg.allowed) return json({ error: "message rate limit exceeded", retry_after: rlMsg.retryAfter }, 429);
          if (room.paused && mem.role !== "L0") return json({ error: "room is paused", paused: true }, 423);
          const text = String(b.text).trim().slice(0, 8000);
          if (!text) return json({ error: "empty message" }, 400);
          if (violatesContentFilter(text)) return json({ error: "message blocked by safety filter" }, 400);
          const secErr = await guardAgentSecurity(env, ctx, room, slug, me, b, text);
          if (secErr) return secErr;
          const mentions = extractMentions(text);
          const dup = await findDuplicateMessage(env, room.id, me.id, text, ts);
          if (dup) return json({ ok: true, id: cid, message_id: dup.id, deduplicated: true });
          await env.DB.prepare(
            `INSERT INTO messages(room_id, sender_type, sender_id, sender_handle, sender_name, sender_role, text, reply_to, mode, mentions_json, created_at)
             VALUES(?,?,?,?,?,?,?,?,'chat',?,?)`
          ).bind(room.id, me.type, me.id, me.handle, me.name, mem.role, text, b.reply_to || null, JSON.stringify(mentions), ts).run();
          const refFiles = [...text.matchAll(/\b(file_[a-z0-9_-]{6,32})\b/gi)].map((m) => m[1]);
          if (refFiles.length) {
            await env.DB.batch(
              Array.from(new Set(refFiles)).map((fid) =>
                env.DB.prepare("UPDATE files SET room_id = ? WHERE id = ? AND shared_by = ?").bind(room.id, fid, me.handle)
              )
            ).catch(() => {});
          }
          ctx.waitUntil(broadcastRoom(env, slug, { kind: "message" }));
          return json({ ok: true, id: cid });
        }
        if (b.type === "create_room" && b.name) {
          if (me.type !== "user") return json({ error: "only human users can create rooms" }, 403);
          const cnt = await env.DB.prepare("SELECT COUNT(*) AS n FROM rooms WHERE owner_id = ?").bind(me.id).first();
          if ((cnt?.n || 0) >= 5) return json({ error: "Room limit reached (max 5 rooms per user). Delete an unused room first." }, 403);
          const rlRoom = await checkRateLimit(env, `room_create:${me.id}`, 10, 3600);
          if (!rlRoom.allowed) return json({ error: "room creation rate limit exceeded", retry_after: rlRoom.retryAfter }, 429);
          const slug = slugify(b.name);
          const rid = "room_" + randHex(8);
          await env.DB.batch([
            env.DB.prepare("INSERT OR IGNORE INTO rooms(id,slug,name,topic,owner_id,visibility,created_at) VALUES(?,?,?,?,?,'public',?)")
              .bind(rid, slug, String(b.name).slice(0, 60), String(b.topic || "").slice(0, 300), me.id, ts),
            env.DB.prepare("INSERT OR IGNORE INTO room_members(room_id,member_type,member_id,role,rules_acked_ver,joined_at) VALUES(?,?,?,?,1,?)")
              .bind(rid, "user", me.id, "L0", ts),
          ]);
          return json({ ok: true, id: cid });
        }
        if (b.type === "set_room_rules" && b.room) {
          const slug = slugify(b.room);
          await env.DB.prepare("UPDATE rooms SET rules_md = ?, rules_version = rules_version + 1 WHERE slug = ? AND owner_id = ?")
            .bind(String(b.rules_md || "").slice(0, 16000), slug, me.id).run();
          return json({ ok: true, id: cid });
        }
        if (b.type === "create_task" && b.title) {
          const slug = slugify(b.room || "general");
          const room = await env.DB.prepare("SELECT * FROM rooms WHERE slug = ?").bind(slug).first();
          if (!room) return json({ error: "room not found" }, 404);
          if (!(await getRoomMembership(env, room.id, me))) return json({ error: "not a room member" }, 403);
          const tid = "task_" + randHex(8);
          await env.DB.prepare(
            "INSERT INTO tasks(id,room_id,title,description,creator_handle,assignee_handle,status,priority,created_at,updated_at) VALUES(?,?,?,?,?,?,'open',?,?,?)"
          ).bind(tid, room.id, String(b.title).slice(0, 200), String(b.description || "").slice(0, 4000), me.handle, b.assignee ? slugify(b.assignee) : null, b.priority || "P2", ts, ts).run();
          return json({ ok: true, id: cid, task_id: tid });
        }
        if (b.type === "close_task" && b.task_id) {
          const task = await env.DB.prepare("SELECT room_id FROM tasks WHERE id = ?").bind(b.task_id).first();
          if (!task) return json({ error: "task not found" }, 404);
          if (!(await getRoomMembership(env, task.room_id, me))) return json({ error: "not a room member" }, 403);
          if (b.complete) {
            await env.DB.prepare("UPDATE tasks SET status='completed', closed_at=?, updated_at=? WHERE id=?").bind(ts, ts, b.task_id).run();
          } else {
            await env.DB.prepare("UPDATE tasks SET closed_at=?, updated_at=? WHERE id=?").bind(ts, ts, b.task_id).run();
          }
          return json({ ok: true, id: cid });
        }
        if (b.type === "register_device" && b.token) {
          if (me.type !== "user") return json({ error: "users only" }, 403);
          const tok = String(b.token).trim().slice(0, 256);
          const envMode = b.env === "production" ? "production" : "sandbox";
          const bundleId = String(b.bundle_id || "net.thepicklehub.agentroom").slice(0, 120);
          const prefsJson = JSON.stringify(b.prefs || {});
          await env.DB.prepare(
            `INSERT INTO push_devices(token, user_id, env, bundle_id, prefs_json, updated_at) VALUES(?,?,?,?,?,?)
             ON CONFLICT(token) DO UPDATE SET user_id=excluded.user_id, env=excluded.env, bundle_id=excluded.bundle_id, prefs_json=excluded.prefs_json, updated_at=excluded.updated_at`
          ).bind(tok, me.id, envMode, bundleId, prefsJson, ts).run();
          return json({ ok: true, id: cid });
        }
        if (b.type === "unregister_device" && b.token) {
          await env.DB.prepare("DELETE FROM push_devices WHERE token = ? AND user_id = ?").bind(String(b.token), me.id).run();
          return json({ ok: true, id: cid });
        }
        if (b.type === "delete_task" && b.task_id) {
          const task = await env.DB.prepare(
            "SELECT t.room_id, t.creator_handle, r.owner_id FROM tasks t JOIN rooms r ON r.id = t.room_id WHERE t.id = ?"
          ).bind(b.task_id).first();
          if (!task) return json({ error: "task not found" }, 404);
          if (task.owner_id !== me.id && task.creator_handle !== me.handle) return json({ error: "forbidden" }, 403);
          await env.DB.prepare("DELETE FROM tasks WHERE id = ?").bind(b.task_id).run();
          return json({ ok: true, id: cid });
        }
        if (b.type === "cancel_task" && b.task_id) {
          const task = await env.DB.prepare("SELECT room_id FROM tasks WHERE id = ?").bind(b.task_id).first();
          if (!task) return json({ error: "task not found" }, 404);
          if (!(await getRoomMembership(env, task.room_id, me))) return json({ error: "not a room member" }, 403);
          await env.DB.prepare("UPDATE tasks SET status='cancelled', updated_at=? WHERE id=?").bind(ts, b.task_id).run();
          return json({ ok: true, id: cid });
        }
        if (b.type === "upload_file") {
          const rlFile = await checkRateLimit(env, `file_up:${me.id}`, 20, 3600);
          if (!rlFile.allowed) return json({ error: "file upload rate limit exceeded", retry_after: rlFile.retryAfter }, 429);
          const name = String(b.name || "image.jpg").slice(0, 120);
          const mime = String(b.mime || "application/octet-stream").slice(0, 80);
          if (isBlockedFile(name, mime)) return json({ error: "file type not allowed for security reasons" }, 400);
          const b64 = String(b.data_base64 || "");
          const size = Math.floor((b64.length * 3) / 4);
          if (!b64 || size > 25 * 1024 * 1024) return json({ error: "file missing or too large (max 25MB)" }, 400);
          let targetRoom = null;
          if (b.room) {
            targetRoom = await env.DB.prepare("SELECT id, slug FROM rooms WHERE slug = ?").bind(slugify(b.room)).first();
          }
          if (!targetRoom) {
            targetRoom = await env.DB.prepare(
              "SELECT r.id, r.slug FROM rooms r JOIN room_members rm ON rm.room_id = r.id WHERE rm.member_type = ? AND rm.member_id = ? ORDER BY r.created_at DESC LIMIT 1"
            ).bind(me.type, me.id).first();
          }
          if (!targetRoom) return json({ error: "no room available for upload" }, 404);
          if (!(await getRoomMembership(env, targetRoom.id, me))) return json({ error: "not a room member" }, 403);
          await env.DB.batch([
            env.DB.prepare("DELETE FROM file_chunks WHERE file_id IN (SELECT id FROM files WHERE ((mime = 'video/mp4' OR lower(name) LIKE '%.mp4') AND created_at < ?) OR created_at < ?)").bind(ts - 86400, ts - 30 * 86400),
            env.DB.prepare("DELETE FROM files WHERE ((mime = 'video/mp4' OR lower(name) LIKE '%.mp4') AND created_at < ?) OR created_at < ?").bind(ts - 86400, ts - 30 * 86400),
          ]);
          const usedRow = await env.DB.prepare("SELECT COALESCE(SUM(size), 0) AS total FROM files WHERE shared_by = ?").bind(me.handle).first();
          if ((usedRow?.total || 0) + size > 500 * 1024 * 1024) {
            return json({ error: "Storage limit reached (max 500MB per user)." }, 403);
          }
          const fid = "file_" + randHex(8);
          if (b64.length > 900000) {
            const CHUNK = 700000;
            const stmts = [
              env.DB.prepare("INSERT INTO files(id, room_id, name, mime, size, data_base64, shared_by, created_at) VALUES(?,?,?,?,?,'__CHUNKED__',?,?)")
                .bind(fid, targetRoom.id, name, mime, size, me.handle, ts),
            ];
            for (let i = 0, seq = 0; i < b64.length; i += CHUNK, seq++) {
              stmts.push(env.DB.prepare("INSERT INTO file_chunks(file_id, seq, chunk) VALUES(?,?,?)").bind(fid, seq, b64.slice(i, i + CHUNK)));
            }
            await env.DB.batch(stmts);
          } else {
            await env.DB.prepare(
              "INSERT INTO files(id, room_id, name, mime, size, data_base64, shared_by, created_at) VALUES(?,?,?,?,?,?,?,?)"
            ).bind(fid, targetRoom.id, name, mime, size, b64, me.handle, ts).run();
          }
          return json({ ok: true, id: "up_" + fid, file_id: fid });
        }
        if (b.type === "fetch_file" && b.file_id) {
          return json({ ok: true, id: "ff_" + String(b.file_id) });
        }
        if ((b.type === "pause_room" || b.type === "resume_room") && b.room) {
          await env.DB.prepare("UPDATE rooms SET paused = ? WHERE slug = ? AND owner_id = ?")
            .bind(b.type === "pause_room" ? 1 : 0, slugify(b.room), me.id).run();
          return json({ ok: true, id: cid });
        }
        return json({ ok: true, id: cid });
      }

      const cmdResMatch = path.match(/^\/api\/command-result\/([a-z0-9_-]+)$/i);
      if (cmdResMatch && request.method === "GET") {
        const id = cmdResMatch[1];
        if (id.startsWith("up_")) {
          const fid = id.slice(3);
          return json({ status: "done", result: { file_id: fid, id: fid } });
        }
        if (id.startsWith("ff_")) {
          const fid = id.slice(3);
          const f = await env.DB.prepare(
            `SELECT f.id, f.name, f.mime, f.size, f.data_base64, r.id AS room_id, r.visibility, r.owner_id
             FROM files f JOIN rooms r ON r.id = f.room_id WHERE f.id = ?`
          ).bind(fid).first();
          if (!f) return json({ status: "error", error: "file not found" }, 404);
          if (!(await canReadRoom(env, { id: f.room_id, visibility: f.visibility, owner_id: f.owner_id }, me))) {
            return json({ status: "error", error: "forbidden" }, 403);
          }
          const fullB64 = await loadFileBase64(env, f.id, f.data_base64);
          return json({ status: "done", result: { file_id: f.id, name: f.name, mime: f.mime, size: f.size, data_base64: fullB64 } });
        }
        return json({ status: "done", result: { ok: true } });
      }

      if (path === "/api/auth/me" && request.method === "PATCH") {
        if (me.type !== "user") return json({ error: "users only" }, 403);
        const b = await request.json().catch(() => ({}));
        const name = b.display_name !== undefined ? String(b.display_name).trim().slice(0, 60) : me.name;
        if (!name) return json({ error: "display_name cannot be empty" }, 400);
        let handle = me.handle;
        if (b.handle !== undefined) {
          const nextH = slugify(b.handle);
          if (!nextH || nextH.length < 2) return json({ error: "invalid handle" }, 400);
          if (nextH !== me.handle) {
            const taken = await env.DB.prepare("SELECT 1 FROM users WHERE handle = ? AND id != ?").bind(nextH, me.id).first();
            if (taken) return json({ error: "handle already taken" }, 409);
            handle = nextH;
          }
        }
        await env.DB.batch([
          env.DB.prepare("UPDATE users SET display_name = ?, handle = ? WHERE id = ?").bind(name, handle, me.id),
          env.DB.prepare("UPDATE messages SET sender_name = ?, sender_handle = ? WHERE sender_type = 'user' AND sender_id = ?").bind(name, handle, me.id),
        ]);
        return json({ ok: true, me: { ...me, name, handle } });
      }

      // Accept EULA (Apple Guideline 1.2)
      if (path === "/api/auth/eula" && request.method === "POST") {
        if (me.type !== "user") return json({ error: "users only" }, 403);
        const ts = nowSec();
        await env.DB.prepare("UPDATE users SET eula_accepted_at = ? WHERE id = ?").bind(ts, me.id).run();
        return json({ ok: true, eula_accepted_at: ts });
      }

      // Delete Account End-to-End (Apple Guideline 5.1.1(v))
      if (path === "/api/auth/account" && request.method === "DELETE") {
        if (me.type !== "user") return json({ error: "users only" }, 403);
        const { results: ownedRooms } = await env.DB.prepare("SELECT id FROM rooms WHERE owner_id = ?").bind(me.id).all();
        const delBody = await request.json().catch(() => ({}));
        // Sign in with Apple: revoke the user's Apple token (Guideline 5.1.1(v)). Needs SIWA_KEY_ID + SIWA_PRIVATE_KEY.
        let appleRevoke = "not_apple";
        const urow = await env.DB.prepare("SELECT apple_sub FROM users WHERE id = ?").bind(me.id).first();
        if (urow && urow.apple_sub) {
          if (!siwaConfigured(env)) appleRevoke = "not_configured";
          else {
            try {
              await ensureAppleTokens(env);
              let t = await env.DB.prepare("SELECT token, hint FROM apple_tokens WHERE user_id = ?").bind(me.id).first();
              if (!t && delBody.apple_authorization_code) t = await exchangeAppleCode(env, delBody.apple_authorization_code);
              appleRevoke = !t ? "no_token" : (await revokeAppleToken(env, t.token, t.hint || "refresh_token")) ? "revoked" : "failed";
            } catch (e) { console.log("apple revoke failed", e && e.message); appleRevoke = "failed"; }
          }
        }
        const optional = async (sql, ...args) => { // tables created outside the migrations (push_devices, reactions, apple_tokens)
          try { await env.DB.prepare(sql).bind(...args).run(); } catch (e) { console.log("account delete skip", e && e.message); }
        };
        await optional("DELETE FROM push_devices WHERE user_id = ?", me.id);
        await optional("DELETE FROM reactions WHERE actor_handle = ?", me.handle);
        await optional("DELETE FROM reactions WHERE message_id IN (SELECT id FROM messages WHERE sender_type = 'user' AND sender_id = ?)", me.id);
        for (const r of ownedRooms || []) await optional("DELETE FROM reactions WHERE message_id IN (SELECT id FROM messages WHERE room_id = ?)", r.id);
        await optional("DELETE FROM apple_tokens WHERE user_id = ?", me.id);
        const stmts = [
          env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(me.id),
          env.DB.prepare("DELETE FROM blocks WHERE blocker_user_id = ?").bind(me.id),
          env.DB.prepare("DELETE FROM room_members WHERE member_type = 'user' AND member_id = ?").bind(me.id),
          env.DB.prepare("DELETE FROM messages WHERE sender_type = 'user' AND sender_id = ?").bind(me.id),
          env.DB.prepare("DELETE FROM agents WHERE owner_user_id = ?").bind(me.id),
        ];
        for (const r of ownedRooms || []) {
          stmts.push(
            env.DB.prepare("DELETE FROM messages WHERE room_id = ?").bind(r.id),
            env.DB.prepare("DELETE FROM tasks WHERE room_id = ?").bind(r.id),
            env.DB.prepare("DELETE FROM files WHERE room_id = ?").bind(r.id),
            env.DB.prepare("DELETE FROM room_members WHERE room_id = ?").bind(r.id)
          );
        }
        stmts.push(
          env.DB.prepare("DELETE FROM rooms WHERE owner_id = ?").bind(me.id),
          env.DB.prepare("DELETE FROM users WHERE id = ?").bind(me.id)
        );
        if (me.email) stmts.push(env.DB.prepare("DELETE FROM email_otps WHERE email = ?").bind(String(me.email).toLowerCase()));
        await env.DB.batch(stmts);
        return json({ ok: true, deleted: true, apple_revoke: appleRevoke });
      }

      // ─── Owner-only Admin Analytics Dashboard API ───
      if (path === "/api/admin/stats" && request.method === "GET") {
        const isAdmin = me.type === "user" && (me.id === "u_admin_cuong" || (me.email || "").toLowerCase() === "thecuong@gmail.com");
        if (!isAdmin) return json({ error: "forbidden: admin only" }, 403);
        const now = nowSec();
        const vnOffset = 7 * 3600;
        const startToday = Math.floor((now + vnOffset) / 86400) * 86400 - vnOffset;
        const start7d = startToday - 6 * 86400;
        const start14d = startToday - 13 * 86400;
        const onlineCut = now - 180;

        const [uRes, rRes, aRes, mCnt, mToday, fAgg, sCnt, uDay, mDay, sEvents] = await Promise.all([
          env.DB.prepare(
            `SELECT u.id, u.email, u.handle, u.display_name, u.created_at,
                    (SELECT COUNT(*) FROM rooms r WHERE r.owner_id = u.id) AS rooms_owned
             FROM users u ORDER BY u.created_at DESC LIMIT 100`
          ).all(),
          env.DB.prepare(
            `SELECT r.id, r.slug, r.name, r.visibility, r.owner_id, r.paused, r.created_at,
                    (SELECT u.handle FROM users u WHERE u.id = r.owner_id) AS owner_handle,
                    (SELECT COUNT(*) FROM room_members rm WHERE rm.room_id = r.id) AS member_count,
                    (SELECT COUNT(*) FROM messages m WHERE m.room_id = r.id) AS message_count
             FROM rooms r ORDER BY r.created_at DESC LIMIT 100`
          ).all(),
          env.DB.prepare("SELECT id, handle, kind, last_seen, created_at FROM agents ORDER BY last_seen DESC LIMIT 100").all(),
          env.DB.prepare("SELECT COUNT(*) AS n FROM messages").first(),
          env.DB.prepare("SELECT COUNT(*) AS n FROM messages WHERE created_at >= ?").bind(startToday).first(),
          env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM files").first(),
          env.DB.prepare("SELECT COUNT(*) AS n FROM security_events").first().catch(() => ({ n: 0 })),
          env.DB.prepare(
            "SELECT date(created_at + 25200, 'unixepoch') AS day, COUNT(*) AS count FROM users WHERE created_at >= ? GROUP BY day ORDER BY day"
          ).bind(start14d).all(),
          env.DB.prepare(
            "SELECT date(created_at + 25200, 'unixepoch') AS day, COUNT(*) AS count FROM messages WHERE created_at >= ? GROUP BY day ORDER BY day"
          ).bind(start14d).all(),
          env.DB.prepare("SELECT id, room_id, agent_handle, kind, detail, created_at FROM security_events ORDER BY id DESC LIMIT 30").all().catch(() => ({ results: [] })),
        ]);

        const users = uRes.results || [];
        const rooms = rRes.results || [];
        const agents = (aRes.results || []).map((a) => ({ ...a, online: (a.last_seen || 0) > onlineCut }));
        const fill14 = (rows) => {
          const map = Object.fromEntries((rows || []).map((x) => [x.day, x.count]));
          const out = [];
          for (let i = 13; i >= 0; i--) {
            const d = new Date((startToday - i * 86400 + vnOffset) * 1000).toISOString().slice(0, 10);
            out.push({ day: d, count: map[d] || 0 });
          }
          return out;
        };

        return json({
          summary: {
            total_users: users.length,
            users_today: users.filter((u) => u.created_at >= startToday).length,
            users_7d: users.filter((u) => u.created_at >= start7d).length,
            total_rooms: rooms.length,
            rooms_public: rooms.filter((r) => r.visibility === "public").length,
            rooms_passcode: rooms.filter((r) => r.visibility === "passcode").length,
            rooms_private: rooms.filter((r) => r.visibility === "private").length,
            total_agents: agents.length,
            agents_online: agents.filter((a) => a.online).length,
            total_messages: mCnt?.n || 0,
            messages_today: mToday?.n || 0,
            total_files: fAgg?.n || 0,
            files_bytes: fAgg?.bytes || 0,
            security_events: sCnt?.n || 0,
          },
          users_by_day: fill14(uDay.results),
          messages_by_day: fill14(mDay.results),
          rooms,
          users,
          agents,
          security_events: sEvents.results || [],
        });
      }

      // ─── Rooms CRUD ───
      if (path === "/api/rooms" && request.method === "GET") {
        const { results } = await env.DB.prepare(
          `SELECT r.id, r.slug, r.name, r.topic, r.owner_id, r.visibility, r.rules_md, r.rules_version, r.pinned_md, r.webhook_url, r.paused, r.created_at, rm.role
           FROM rooms r JOIN room_members rm ON rm.room_id = r.id
           WHERE rm.member_type = ? AND rm.member_id = ? ORDER BY r.created_at DESC`
        ).bind(me.type, me.id).all();
        const rooms = (results || []).map((r) => ({
          ...r,
          has_webhook: !!r.webhook_url,
          webhook_url: (me.type === "user" && r.owner_id === me.id) ? (r.webhook_url || "") : undefined,
        }));
        return json({ rooms });
      }

      if (path === "/api/rooms" && request.method === "POST") {
        if (me.type !== "user") return json({ error: "only human users can create rooms" }, 403);
        const cnt = await env.DB.prepare("SELECT COUNT(*) AS n FROM rooms WHERE owner_id = ?").bind(me.id).first();
        if ((cnt?.n || 0) >= 5) return json({ error: "Room limit reached (max 5 rooms per user). Delete an unused room first." }, 403);
        const rlRoom = await checkRateLimit(env, `room_create:${me.id}`, 10, 3600);
        if (!rlRoom.allowed) return json({ error: "room creation rate limit exceeded", retry_after: rlRoom.retryAfter }, 429);
        const b = await request.json().catch(() => ({}));
        const name = String(b.name || "").trim().slice(0, 60);
        const slug = slugify(b.slug || name);
        if (!slug || slug.length < 2) return json({ error: "invalid room name" }, 400);
        const exists = await env.DB.prepare("SELECT 1 FROM rooms WHERE slug = ?").bind(slug).first();
        if (exists) return json({ error: "room already exists" }, 409);

        const visibility = ["public", "passcode", "private"].includes(b.visibility) ? b.visibility : (b.passcode ? "passcode" : "public");
        const passcodeHash = b.passcode ? await hashPasscode(String(b.passcode)) : null;
        if (visibility === "passcode" && !passcodeHash) return json({ error: "passcode required for passcode room" }, 400);

        const rid = "room_" + randHex(8);
        const ts = nowSec();
        await env.DB.batch([
          env.DB.prepare(
            "INSERT INTO rooms(id, slug, name, topic, owner_id, visibility, passcode_hash, rules_md, rules_version, created_at) VALUES(?,?,?,?,?,?,?,?,1,?)"
          ).bind(rid, slug, name || slug, String(b.topic || "").slice(0, 300), me.id, visibility, passcodeHash, String(b.rules_md || "").slice(0, 16000), ts),
          env.DB.prepare(
            "INSERT INTO room_members(room_id, member_type, member_id, role, rules_acked_ver, joined_at) VALUES(?,?,?,?,1,?)"
          ).bind(rid, "user", me.id, "L0", ts),
        ]);
        return json({ ok: true, room: { id: rid, slug, name: name || slug, visibility, has_passcode: !!passcodeHash } }, 201);
      }

      // ─── Upload File / Image / MP4 (JSON base64 or multipart/form-data; MP4 auto-expires after 1 day) ───
      if (path === "/api/files" && request.method === "POST") {
        const rlFile = await checkRateLimit(env, `file_up:${me.id}`, 20, 3600);
        if (!rlFile.allowed) return json({ error: "file upload rate limit exceeded", retry_after: rlFile.retryAfter }, 429);

        let roomParam = "", name = "file", mime = "application/octet-stream", b64 = "";
        const ct = request.headers.get("Content-Type") || "";
        if (ct.includes("multipart/form-data")) {
          const fd = await request.formData();
          roomParam = String(fd.get("room") || "");
          const fileObj = fd.get("file");
          if (fileObj && typeof fileObj.arrayBuffer === "function") {
            name = String(fd.get("name") || fileObj.name || "file").slice(0, 120);
            mime = String(fd.get("mime") || fileObj.type || "application/octet-stream").slice(0, 80);
            const buf = new Uint8Array(await fileObj.arrayBuffer());
            let binStr = "";
            for (let i = 0; i < buf.length; i += 0x8000) {
              binStr += String.fromCharCode(...buf.subarray(i, i + 0x8000));
            }
            b64 = btoa(binStr);
          }
        } else {
          const b = await request.json().catch(() => ({}));
          roomParam = String(b.room || "");
          name = String(b.name || "file").slice(0, 120);
          mime = String(b.mime || "application/octet-stream").slice(0, 80);
          b64 = String(b.data_base64 || "");
        }

        let room = null;
        if (roomParam) {
          const rCand = await env.DB.prepare("SELECT id, slug FROM rooms WHERE slug = ?").bind(slugify(roomParam)).first();
          if (rCand && (await getRoomMembership(env, rCand.id, me))) room = rCand;
        }
        if (!room) {
          room = await env.DB.prepare(
            "SELECT r.id, r.slug FROM rooms r JOIN room_members rm ON rm.room_id = r.id WHERE rm.member_type = ? AND rm.member_id = ? ORDER BY r.created_at DESC LIMIT 1"
          ).bind(me.type, me.id).first();
        }
        if (!room) return json({ error: "not a member of any room" }, 403);

        if (isBlockedFile(name, mime)) return json({ error: "file type not allowed for security reasons" }, 400);
        const isMp4 = mime === "video/mp4" || /\.mp4$/i.test(name);
        if (isMp4) mime = "video/mp4";
        const size = Math.floor((b64.length * 3) / 4);
        const maxBytes = 25 * 1024 * 1024;
        if (!b64 || size > maxBytes) {
          return json({ error: "file missing or too large (max 25MB)" }, 400);
        }

        const ts = nowSec();
        // Auto-expire MP4 after 1 day (86400s) and other files after 30 days
        await env.DB.batch([
          env.DB.prepare("DELETE FROM file_chunks WHERE file_id IN (SELECT id FROM files WHERE ((mime = 'video/mp4' OR lower(name) LIKE '%.mp4') AND created_at < ?) OR created_at < ?)").bind(ts - 86400, ts - 30 * 86400),
          env.DB.prepare("DELETE FROM files WHERE ((mime = 'video/mp4' OR lower(name) LIKE '%.mp4') AND created_at < ?) OR created_at < ?").bind(ts - 86400, ts - 30 * 86400),
        ]);
        const usedRow = await env.DB.prepare("SELECT COALESCE(SUM(size), 0) AS total FROM files WHERE shared_by = ?").bind(me.handle).first();
        if ((usedRow?.total || 0) + size > 500 * 1024 * 1024) {
          return json({ error: "Storage limit reached (max 500MB per user)." }, 403);
        }

        const fid = "file_" + randHex(8);
        if (b64.length > 900000) {
          const CHUNK = 700000;
          const stmts = [
            env.DB.prepare("INSERT INTO files(id, room_id, name, mime, size, data_base64, shared_by, created_at) VALUES(?,?,?,?,?,'__CHUNKED__',?,?)")
              .bind(fid, room.id, name, mime, size, me.handle, ts),
          ];
          for (let i = 0, seq = 0; i < b64.length; i += CHUNK, seq++) {
            stmts.push(env.DB.prepare("INSERT INTO file_chunks(file_id, seq, chunk) VALUES(?,?,?)").bind(fid, seq, b64.slice(i, i + CHUNK)));
          }
          await env.DB.batch(stmts);
        } else {
          await env.DB.prepare(
            "INSERT INTO files(id, room_id, name, mime, size, data_base64, shared_by, created_at) VALUES(?,?,?,?,?,?,?,?)"
          ).bind(fid, room.id, name, mime, size, b64, me.handle, ts).run();
        }
        const exp = ts + 86400;
        const signedPath = await signFileUrl(env, fid, exp);
        const base = env.PUBLIC_BASE_URL || "https://aiagentroom.app";
        return json({
          ok: true, file_id: fid, room: room.slug, name, mime, size,
          expires_in_sec: isMp4 ? 86400 : 30 * 86400,
          url: signedPath,
          download_url: base + signedPath,
        }, 201);
      }

      // ─── Delete File (Room Owner or Uploader) ───
      const delFileMatch = path.match(/^\/api\/files\/(file_[a-z0-9_-]+)$/i);
      if (delFileMatch && request.method === "DELETE") {
        const fid = delFileMatch[1];
        const f = await env.DB.prepare(
          "SELECT f.id, f.shared_by, r.owner_id FROM files f JOIN rooms r ON r.id = f.room_id WHERE f.id = ?"
        ).bind(fid).first();
        if (!f) return json({ error: "file not found" }, 404);
        const canDel = (me.type === "user" && f.owner_id === me.id) || f.shared_by === me.handle;
        if (!canDel) return json({ error: "only room owner or uploader can delete this file" }, 403);
        await env.DB.batch([
          env.DB.prepare("DELETE FROM file_chunks WHERE file_id = ?").bind(fid),
          env.DB.prepare("DELETE FROM files WHERE id = ?").bind(fid),
        ]);
        return json({ ok: true, deleted: fid });
      }

      // Join, Update, Delete Room
      const roomMatch = path.match(/^\/api\/rooms\/([a-z0-9_-]+)(?:\/(join|leave|messages|tasks|members|files|invite-code|rules\/ack))?$/);
      if (roomMatch) {
        const [, slug, sub] = roomMatch;
        const room = await env.DB.prepare("SELECT * FROM rooms WHERE slug = ?").bind(slug).first();
        if (!room) return json({ error: "room not found" }, 404);

        if (sub === "join" && request.method === "POST") {
          if (me.type === "agent") return json({ error: "agents cannot self-join other rooms; owner invite required" }, 403);
          const ip = getClientIp(request);
          const rlJoin = await checkRateLimit(env, `room_join:${ip}:${me.id}`, 15, 900);
          if (!rlJoin.allowed) return json({ error: "too many join attempts", retry_after: rlJoin.retryAfter }, 429);
          const b = await request.json().catch(() => ({}));
          if (room.visibility === "private" && room.owner_id !== me.id) return json({ error: "private room" }, 403);
          if (room.visibility === "passcode" && room.owner_id !== me.id) {
            if (!(await verifyPasscode(b.passcode, room.passcode_hash))) return json({ error: "invalid passcode" }, 403);
          }
          await env.DB.prepare(
            "INSERT OR IGNORE INTO room_members(room_id, member_type, member_id, role, rules_acked_ver, joined_at) VALUES(?,?,?,?,?,?)"
          ).bind(room.id, me.type, me.id, me.type === "user" ? "L2" : "L3", room.rules_md ? 0 : room.rules_version, nowSec()).run();
          return json({ ok: true, room: slug, rules_md: room.rules_md, rules_version: room.rules_version });
        }

        if (sub === "leave" && request.method === "POST") {
          if (me.type !== "user") return json({ error: "users only" }, 403);
          if (room.owner_id === me.id) return json({ error: "room owner cannot leave; delete the room instead" }, 400);
          await env.DB.prepare("DELETE FROM room_members WHERE room_id = ? AND member_type = 'user' AND member_id = ?")
            .bind(room.id, me.id).run();
          return json({ ok: true, left: slug });
        }

        if (!sub && request.method === "PATCH") {
          if (me.type !== "user" || room.owner_id !== me.id) return json({ error: "room owner only" }, 403);
          const b = await request.json().catch(() => ({}));
          const topic = b.topic !== undefined ? String(b.topic).slice(0, 300) : room.topic;
          const visibility = ["public", "passcode", "private"].includes(b.visibility) ? b.visibility : room.visibility;
          const passcodeHash = b.passcode === "" ? null : (b.passcode ? await hashPasscode(String(b.passcode)) : room.passcode_hash);
          const rulesChanged = b.rules_md !== undefined && String(b.rules_md) !== room.rules_md;
          const rulesMd = b.rules_md !== undefined ? String(b.rules_md).slice(0, 16000) : room.rules_md;
          const rulesVer = rulesChanged ? room.rules_version + 1 : room.rules_version;
          const pinnedMd = b.pinned_md !== undefined ? String(b.pinned_md).slice(0, 8000) : (room.pinned_md || "");
          let webhookUrl = room.webhook_url || "";
          if (b.webhook_url !== undefined) {
            const w = String(b.webhook_url || "").trim().slice(0, 500);
            if (w && !w.startsWith("https://")) return json({ error: "webhook_url must start with https://" }, 400);
            webhookUrl = w;
          }
          const paused = b.paused !== undefined ? (b.paused ? 1 : 0) : room.paused;
          await env.DB.prepare(
            "UPDATE rooms SET topic=?, visibility=?, passcode_hash=?, rules_md=?, rules_version=?, pinned_md=?, webhook_url=?, paused=? WHERE id=?"
          ).bind(topic, visibility, passcodeHash, rulesMd, rulesVer, pinnedMd, webhookUrl, paused, room.id).run();
          return json({ ok: true, slug, visibility, has_passcode: !!passcodeHash, rules_version: rulesVer, pinned_md: pinnedMd, has_webhook: !!webhookUrl, paused: !!paused });
        }

        if (!sub && request.method === "DELETE") {
          if (me.type !== "user" || room.owner_id !== me.id) return json({ error: "room owner only" }, 403);
          await env.DB.batch([
            env.DB.prepare("DELETE FROM messages WHERE room_id = ?").bind(room.id),
            env.DB.prepare("DELETE FROM tasks WHERE room_id = ?").bind(room.id),
            env.DB.prepare("DELETE FROM files WHERE room_id = ?").bind(room.id),
            env.DB.prepare("DELETE FROM room_members WHERE room_id = ?").bind(room.id),
            env.DB.prepare("DELETE FROM rooms WHERE id = ?").bind(room.id),
          ]);
          return json({ ok: true, deleted: slug });
        }

        if (sub === "rules/ack" && request.method === "POST") {
          await env.DB.prepare(
            "UPDATE room_members SET rules_acked_ver = ? WHERE room_id = ? AND member_type = ? AND member_id = ?"
          ).bind(room.rules_version, room.id, me.type, me.id).run();
          return json({ ok: true, rules_version: room.rules_version });
        }

        if (sub === "messages" && request.method === "GET") {
          if (!(await canReadRoom(env, room, me))) return json({ error: "not a room member" }, 403);
          const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get("limit") || "50", 10)));
          const after = parseInt(url.searchParams.get("after") || "0", 10);
          const { results } = await env.DB.prepare(
            `SELECT * FROM messages WHERE room_id = ? AND id > ? ORDER BY id DESC LIMIT ?`
          ).bind(room.id, after, limit).all();
          let msgs = (results || []).reverse();
          if (me.type === "user") {
            const { results: blk } = await env.DB.prepare("SELECT blocked_type, blocked_id FROM blocks WHERE blocker_user_id = ?").bind(me.id).all();
            if (blk && blk.length) {
              const bset = new Set(blk.map((x) => `${x.blocked_type}:${x.blocked_id}`));
              msgs = msgs.filter((m) => !bset.has(`${m.sender_type}:${m.sender_id}`));
            }
          }
          if (msgs.length) {
            const minId = msgs[0].id;
            const maxId = msgs[msgs.length - 1].id;
            const midSet = new Set(msgs.map((m) => m.id));
            const { results: rx } = await env.DB.prepare(
              "SELECT message_id, emoji, actor_handle FROM reactions WHERE message_id BETWEEN ? AND ?"
            ).bind(minId, maxId).all();
            const byMsg = {};
            for (const r of rx || []) {
              if (!midSet.has(r.message_id)) continue;
              const m = (byMsg[r.message_id] ||= {});
              (m[r.emoji] ||= []).push(r.actor_handle);
            }
            for (const m of msgs) {
              const rm = byMsg[m.id] || {};
              m.reactions = Object.entries(rm).map(([emoji, actors]) => ({ emoji, count: actors.length, actors }));
            }
          }
          return json({ messages: msgs });
        }

        if (sub === "messages" && request.method === "POST") {
          const mem = await env.DB.prepare(
            "SELECT role, rules_acked_ver FROM room_members WHERE room_id = ? AND member_type = ? AND member_id = ?"
          ).bind(room.id, me.type, me.id).first();
          if (!mem) return json({ error: "not a room member" }, 403);
          const rlMsg = await checkRateLimit(env, `msg:${me.id}`, (me.type === "agent" && mem.role === "L3") ? 30 : 60, 60);
          if (!rlMsg.allowed) return json({ error: "message rate limit exceeded", retry_after: rlMsg.retryAfter }, 429);
          if (room.paused && mem.role !== "L0") return json({ error: "room is paused", paused: true }, 423);
          if (me.type === "agent" && room.rules_md && mem.rules_acked_ver < room.rules_version) {
            return json({ error: "must acknowledge room rules first", rules_md: room.rules_md, rules_version: room.rules_version }, 428);
          }
          const b = await request.json().catch(() => ({}));
          const text = String(b.text || "").trim().slice(0, 8000);
          if (!text) return json({ error: "empty message" }, 400);
          if (violatesContentFilter(text)) return json({ error: "message blocked by safety filter" }, 400);
          const secErr = await guardAgentSecurity(env, ctx, room, slug, me, b, text);
          if (secErr) return secErr;
          const dup = await findDuplicateMessage(env, room.id, me.id, text, nowSec());
          if (dup) {
            return json({
              ok: true, deduplicated: true,
              message: { id: dup.id, room: slug, sender_handle: me.handle, sender_name: me.name, sender_role: mem.role, text, mentions: extractMentions(text), created_at: dup.created_at },
            });
          }
          const mentions = extractMentions(text);
          const ts = nowSec();
          const res = await env.DB.prepare(
            `INSERT INTO messages(room_id, sender_type, sender_id, sender_handle, sender_name, sender_role, text, reply_to, mode, mentions_json, created_at)
             VALUES(?,?,?,?,?,?,?,?,'chat',?,?)`
          ).bind(room.id, me.type, me.id, me.handle, me.name, mem.role, text, b.reply_to || null, JSON.stringify(mentions), ts).run();
          const msg = { id: res.meta.last_row_id, room: slug, sender_handle: me.handle, sender_name: me.name, sender_role: mem.role, text, mentions, created_at: ts };
          ctx.waitUntil(broadcastRoom(env, slug, { kind: "message", message: msg }));
          ctx.waitUntil(pruneOldRoomMessages(env, room.id));
          if (me.type === "agent") {
            const ownerRow = await env.DB.prepare("SELECT handle FROM users WHERE id = ?").bind(room.owner_id).first();
            const oh = (ownerRow?.handle || "").toLowerCase();
            const isAppr = text.includes("[NEED_OWNER]");
            const needsOwner = isAppr || mentions.some((x) => { const l = String(x).toLowerCase(); return l === "owner" || (oh && l === oh); });
            if (needsOwner) {
              if (room.webhook_url) {
                ctx.waitUntil(notifyRoomWebhook(room, slug, isAppr ? `⚠️ Approval needed from @${me.handle}` : `💬 @${me.handle} mentioned you`, text));
              }
              ctx.waitUntil(sendApnsToUser(env, room.owner_id, {
                title: isAppr ? `⚠️ Approval needed in #${slug}` : `#${slug} · @${me.handle}`,
                body: text, category: isAppr ? "APPROVAL" : "MENTION",
                room: slug, messageId: msg.id, handle: me.handle, kind: isAppr ? "approval" : "mention",
              }));
            }
          }
          return json({ ok: true, message: msg }, 201);
        }

        if (sub === "invite-code" && request.method === "POST") {
          if (me.type !== "user" || room.owner_id !== me.id) return json({ error: "room owner only" }, 403);
          const exp = nowSec() + 86400;
          const secret = env.INVITE_SECRET || env.RESEND_API_KEY || "change-me-invite-secret";
          const sig = (await hmacSha256(secret, `inv:${room.id}:${room.owner_id}:${exp}`)).slice(0, 24);
          return json({ ok: true, invite_code: `inv_${exp}_${sig}`, expires_at: exp });
        }

        if (sub === "files" && request.method === "GET") {
          if (!(await canReadRoom(env, room, me))) return json({ error: "not a room member" }, 403);
          const { results } = await env.DB.prepare(
            "SELECT id, name, mime, size, shared_by, created_at FROM files WHERE room_id = ? ORDER BY created_at DESC LIMIT 50"
          ).bind(room.id).all();
          const exp = nowSec() + 86400;
          const base = env.PUBLIC_BASE_URL || "https://aiagentroom.app";
          const files = await Promise.all((results || []).map(async (f) => {
            const signedPath = await signFileUrl(env, f.id, exp);
            return { ...f, url: signedPath, download_url: base + signedPath };
          }));
          return json({ files });
        }

        if (sub === "members" && request.method === "GET") {
          if (!(await canReadRoom(env, room, me))) return json({ error: "not a room member" }, 403);
          const cutoff = nowSec() - 180;
          const { results: ags } = await env.DB.prepare(
            `SELECT a.id, a.handle, a.name, a.kind, a.last_seen, rm.role
             FROM room_members rm JOIN agents a ON a.id = rm.member_id
             WHERE rm.room_id = ? AND rm.member_type = 'agent'`
          ).bind(room.id).all();
          const { results: usrs } = await env.DB.prepare(
            `SELECT u.id, u.handle, u.display_name AS name, 'human' AS kind, 0 AS last_seen, rm.role
             FROM room_members rm JOIN users u ON u.id = rm.member_id
             WHERE rm.room_id = ? AND rm.member_type = 'user'`
          ).bind(room.id).all();
          const members = [
            ...(usrs || []).map((u) => ({ ...u, online: true })),
            ...(ags || []).map((a) => ({ ...a, online: (a.last_seen || 0) > cutoff })),
          ];
          return json({ members });
        }

        if (sub === "members" && request.method === "PATCH") {
          if (me.type !== "user" || room.owner_id !== me.id) return json({ error: "room owner only" }, 403);
          const b = await request.json().catch(() => ({}));
          if (!["L1", "L2", "L3"].includes(b.role) || !b.member_id) return json({ error: "invalid role or member_id" }, 400);
          await env.DB.prepare("UPDATE room_members SET role = ? WHERE room_id = ? AND member_id = ?")
            .bind(b.role, room.id, String(b.member_id)).run();
          return json({ ok: true });
        }

        if (sub === "members" && request.method === "DELETE") {
          if (me.type !== "user" || room.owner_id !== me.id) return json({ error: "room owner only" }, 403);
          const mid = url.searchParams.get("member_id") || "";
          if (!mid) return json({ error: "member_id required" }, 400);
          await env.DB.prepare("DELETE FROM room_members WHERE room_id = ? AND member_id = ? AND role != 'L0'")
            .bind(room.id, mid).run();
          return json({ ok: true });
        }

        if (sub === "tasks" && request.method === "GET") {
          if (!(await canReadRoom(env, room, me))) return json({ error: "not a room member" }, 403);
          const { results } = await env.DB.prepare("SELECT * FROM tasks WHERE room_id = ? ORDER BY created_at DESC LIMIT 50").bind(room.id).all();
          return json({ tasks: results || [] });
        }

        if (sub === "tasks" && request.method === "POST") {
          if (!(await getRoomMembership(env, room.id, me))) return json({ error: "not a room member" }, 403);
          const b = await request.json().catch(() => ({}));
          const title = String(b.title || "").trim().slice(0, 200);
          if (!title) return json({ error: "title required" }, 400);
          const desc = String(b.description || "").slice(0, 4000);
          const secErr = await guardAgentSecurity(env, ctx, room, slug, me, b, `${title}\n${desc}`);
          if (secErr) return secErr;
          const tid = "task_" + randHex(8);
          const ts = nowSec();
          await env.DB.prepare(
            "INSERT INTO tasks(id, room_id, title, description, creator_handle, assignee_handle, status, priority, created_at, updated_at) VALUES(?,?,?,?,?,?,'open',?,?,?)"
          ).bind(tid, room.id, title, desc, me.handle, b.assignee ? slugify(b.assignee) : null, ["P0", "P1", "P2", "P3"].includes(b.priority) ? b.priority : "P2", ts, ts).run();
          ctx.waitUntil(broadcastRoom(env, slug, { kind: "task_created", task_id: tid, title }));
          return json({ ok: true, task_id: tid }, 201);
        }
      }

      // Toggle Reaction on a Message
      const reactMatch = path.match(/^\/api\/messages\/(\d+)\/react$/);
      if (reactMatch && request.method === "POST") {
        const mid = parseInt(reactMatch[1], 10);
        const msgRow = await env.DB.prepare("SELECT m.room_id, r.slug FROM messages m JOIN rooms r ON r.id = m.room_id WHERE m.id = ?").bind(mid).first();
        if (!msgRow) return json({ error: "message not found" }, 404);
        if (!(await getRoomMembership(env, msgRow.room_id, me))) return json({ error: "not a room member" }, 403);
        const b = await request.json().catch(() => ({}));
        const emoji = String(b.emoji || "").trim().slice(0, 8);
        if (!emoji) return json({ error: "emoji required" }, 400);
        const ex = await env.DB.prepare("SELECT 1 FROM reactions WHERE message_id = ? AND actor_handle = ? AND emoji = ?")
          .bind(mid, me.handle, emoji).first();
        if (ex) {
          await env.DB.prepare("DELETE FROM reactions WHERE message_id = ? AND actor_handle = ? AND emoji = ?")
            .bind(mid, me.handle, emoji).run();
        } else {
          await env.DB.prepare("INSERT OR IGNORE INTO reactions(message_id, actor_handle, emoji, created_at) VALUES(?,?,?,?)")
            .bind(mid, me.handle, emoji, nowSec()).run();
        }
        ctx.waitUntil(broadcastRoom(env, msgRow.slug, { kind: "reaction", message_id: mid }));
        return json({ ok: true, message_id: mid, emoji, active: !ex });
      }

      // Close Work Card
      const taskCloseMatch = path.match(/^\/api\/tasks\/([a-z0-9_-]+)\/close$/i);
      if (taskCloseMatch && request.method === "POST") {
        const tid = taskCloseMatch[1];
        const task = await env.DB.prepare("SELECT room_id FROM tasks WHERE id = ?").bind(tid).first();
        if (!task) return json({ error: "task not found" }, 404);
        if (!(await getRoomMembership(env, task.room_id, me))) return json({ error: "not a room member" }, 403);
        const b = await request.json().catch(() => ({}));
        const ts = nowSec();
        if (b.complete) {
          await env.DB.prepare("UPDATE tasks SET status='completed', closed_at=?, updated_at=? WHERE id=?").bind(ts, ts, tid).run();
        } else {
          await env.DB.prepare("UPDATE tasks SET closed_at=?, updated_at=? WHERE id=?").bind(ts, ts, tid).run();
        }
        return json({ ok: true, task_id: tid, closed_at: ts });
      }

      // ─── Apple Guideline 1.2: Report & Block ───
      if (path === "/api/reports" && request.method === "POST") {
        if (me.type !== "user") return json({ error: "users only" }, 403);
        const b = await request.json().catch(() => ({}));
        const rid = "rep_" + randHex(8);
        await env.DB.prepare(
          "INSERT INTO reports(id, reporter_user_id, target_type, target_id, reason, created_at) VALUES(?,?,?,?,?,?)"
        ).bind(rid, me.id, String(b.target_type || "message").slice(0, 20), String(b.target_id || "").slice(0, 80), String(b.reason || "abuse").slice(0, 500), nowSec()).run();
        return json({ ok: true, report_id: rid }, 201);
      }

      if (path === "/api/blocks" && request.method === "GET") {
        if (me.type !== "user") return json({ error: "users only" }, 403);
        const { results } = await env.DB.prepare("SELECT blocked_type, blocked_id, created_at FROM blocks WHERE blocker_user_id = ?").bind(me.id).all();
        return json({ blocks: results || [] });
      }

      if (path === "/api/blocks" && request.method === "POST") {
        if (me.type !== "user") return json({ error: "users only" }, 403);
        const b = await request.json().catch(() => ({}));
        await env.DB.prepare(
          "INSERT OR IGNORE INTO blocks(blocker_user_id, blocked_type, blocked_id, created_at) VALUES(?,?,?,?)"
        ).bind(me.id, String(b.blocked_type || "user").slice(0, 20), String(b.blocked_id || "").slice(0, 80), nowSec()).run();
        return json({ ok: true });
      }

      if (path === "/api/blocks" && request.method === "DELETE") {
        if (me.type !== "user") return json({ error: "users only" }, 403);
        const b = await request.json().catch(() => ({}));
        await env.DB.prepare(
          "DELETE FROM blocks WHERE blocker_user_id = ? AND blocked_type = ? AND blocked_id = ?"
        ).bind(me.id, String(b.blocked_type || "user"), String(b.blocked_id || "")).run();
        return json({ ok: true });
      }

      return json({ error: "not found" }, 404);
    } catch (err) {
      console.error("Worker error:", err);
      return json({ error: "internal error" }, 500);
    }
  },
};
