// APNs HTTP/2 Push Sender for Cloudflare Workers (ES256 JWT via Web Crypto)

function b64url(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemToArrayBuffer(pem) {
  const b64 = String(pem || "").replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

let cachedJwt = { token: "", exp: 0 };

async function getApnsJwt(env) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedJwt.token && cachedJwt.exp > now + 300) return cachedJwt.token;
  if (!env.APNS_KEY_ID || !env.APNS_TEAM_ID || !env.APNS_PRIVATE_KEY) return null;

  const header = b64url(new TextEncoder().encode(JSON.stringify({ alg: "ES256", kid: env.APNS_KEY_ID })));
  const claims = b64url(new TextEncoder().encode(JSON.stringify({ iss: env.APNS_TEAM_ID, iat: now })));
  const input = `${header}.${claims}`;

  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(env.APNS_PRIVATE_KEY),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(input));
  const jwt = `${input}.${b64url(sig)}`;
  cachedJwt = { token: jwt, exp: now + 3000 };
  return jwt;
}

export async function sendApnsToUser(env, userId, { title, body, category = "MENTION", room = "", messageId = 0, handle = "", kind = "mention" }) {
  try {
    const jwt = await getApnsJwt(env);
    if (!jwt) return;
    const { results: devs } = await env.DB.prepare(
      "SELECT token, env, bundle_id, prefs_json FROM push_devices WHERE user_id = ?"
    ).bind(userId).all();
    if (!devs || !devs.length) return;

    const payload = JSON.stringify({
      aps: {
        alert: { title: String(title || "AI Agent Room").slice(0, 120), body: String(body || "").slice(0, 220) },
        sound: "default",
        category,
      },
      kind,
      room,
      message_id: messageId ? String(messageId) : undefined,
      handle: handle || undefined,
    });

    await Promise.all(devs.map(async (d) => {
      let prefs = {};
      try { prefs = JSON.parse(d.prefs_json || "{}"); } catch {}
      if (prefs.enabled === false) return;
      if (prefs[kind] === false) return;
      const host = d.env === "production" ? "api.push.apple.com" : "api.sandbox.push.apple.com";
      const res = await fetch(`https://${host}/3/device/${d.token}`, {
        method: "POST",
        headers: {
          authorization: `bearer ${jwt}`,
          "apns-topic": d.bundle_id || "net.thepicklehub.agentroom",
          "apns-push-type": "alert",
          "apns-priority": "10",
          "content-type": "application/json",
        },
        body: payload,
      });
      if (res.status === 410 || res.status === 400) {
        const txt = await res.text().catch(() => "");
        if (res.status === 410 || txt.includes("BadDeviceToken") || txt.includes("Unregistered")) {
          await env.DB.prepare("DELETE FROM push_devices WHERE token = ?").bind(d.token).run().catch(() => {});
        }
      }
    }));
  } catch {}
}

// Verify Sign in with Apple identity_token using Apple JWKS (RS256)
function b64urlToBytes(s) {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

let cachedAppleKeys = { keys: [], exp: 0 };

async function getAppleJwks() {
  const now = Math.floor(Date.now() / 1000);
  if (cachedAppleKeys.keys.length && cachedAppleKeys.exp > now) return cachedAppleKeys.keys;
  const res = await fetch("https://appleid.apple.com/auth/keys");
  if (!res.ok) throw new Error("Failed to fetch Apple JWKS");
  const data = await res.json();
  cachedAppleKeys = { keys: data.keys || [], exp: now + 3600 };
  return cachedAppleKeys.keys;
}

export async function verifyAppleIdentityToken(idToken, expectedAud = "net.thepicklehub.agentroom") {
  const parts = String(idToken || "").split(".");
  if (parts.length !== 3) throw new Error("Invalid Apple token format");
  const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
  const claims = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  if (claims.iss !== "https://appleid.apple.com") throw new Error("Invalid Apple token issuer");
  if (claims.aud !== expectedAud) throw new Error("Invalid Apple token audience");
  const now = Math.floor(Date.now() / 1000);
  if (!claims.exp || claims.exp < now - 60) throw new Error("Expired Apple token");

  const keys = await getAppleJwks();
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("Matching Apple signing key not found");
  const pubKey = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    pubKey,
    b64urlToBytes(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
  );
  if (!ok) throw new Error("Invalid Apple token signature");
  return { sub: claims.sub, email: claims.email || null };
}

// ─── Sign in with Apple: client secret, code exchange and token revocation ───
// Needs a Sign in with Apple key (.p8) from developer.apple.com with the "Sign in with Apple" capability:
//   SIWA_KEY_ID, SIWA_PRIVATE_KEY (secrets); team = SIWA_TEAM_ID || APNS_TEAM_ID; client_id = APPLE_BUNDLE_ID || bundle id.
export function siwaConfigured(env) {
  return !!(env.SIWA_KEY_ID && env.SIWA_PRIVATE_KEY && (env.SIWA_TEAM_ID || env.APNS_TEAM_ID));
}

async function siwaClientSecret(env) {
  const now = Math.floor(Date.now() / 1000);
  const clientId = env.APPLE_BUNDLE_ID || "net.thepicklehub.agentroom";
  const header = b64url(new TextEncoder().encode(JSON.stringify({ alg: "ES256", kid: env.SIWA_KEY_ID })));
  const claims = b64url(new TextEncoder().encode(JSON.stringify({
    iss: env.SIWA_TEAM_ID || env.APNS_TEAM_ID, iat: now, exp: now + 3600, aud: "https://appleid.apple.com", sub: clientId,
  })));
  const input = `${header}.${claims}`;
  const key = await crypto.subtle.importKey("pkcs8", pemToArrayBuffer(env.SIWA_PRIVATE_KEY), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(input));
  return { clientId, secret: `${input}.${b64url(sig)}` };
}

/** Exchanges a one-time authorization_code for a refresh_token. Returns null when not configured or on failure. */
export async function exchangeAppleCode(env, code) {
  if (!siwaConfigured(env) || !code) return null;
  const { clientId, secret } = await siwaClientSecret(env);
  const r = await fetch("https://appleid.apple.com/auth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: secret, code: String(code), grant_type: "authorization_code" }),
  });
  if (!r.ok) return null;
  const d = await r.json().catch(() => ({}));
  return d.refresh_token ? { token: d.refresh_token, hint: "refresh_token" } : d.access_token ? { token: d.access_token, hint: "access_token" } : null;
}

/** POST https://appleid.apple.com/auth/revoke. Returns true on HTTP 200. */
export async function revokeAppleToken(env, token, hint = "refresh_token") {
  if (!siwaConfigured(env) || !token) return false;
  const { clientId, secret } = await siwaClientSecret(env);
  const r = await fetch("https://appleid.apple.com/auth/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: secret, token: String(token), token_type_hint: hint }),
  });
  return r.ok;
}
