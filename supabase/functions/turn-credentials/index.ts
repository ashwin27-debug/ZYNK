import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store"
};

const DEFAULT_STUN_SERVERS: RTCIceServer[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
  { urls: ["stun:stun2.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }
];

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function parseCustomTurnServers(): RTCIceServer[] {
  const rawUrls = (Deno.env.get("TURN_URLS") || "").trim();
  const username = (Deno.env.get("TURN_USERNAME") || "").trim();
  const credential = (Deno.env.get("TURN_CREDENTIAL") || "").trim();
  if (!rawUrls || !username || !credential) return [];

  const urls = rawUrls
    .split(",")
    .map((u) => u.trim())
    .filter((u) => /^turns?:/i.test(u));

  if (!urls.length) return [];
  return [{ urls, username, credential }];
}

async function fetchCloudflareTurnServers(): Promise<RTCIceServer[] | null> {
  const keyId = (Deno.env.get("CLOUDFLARE_TURN_KEY_ID") || "").trim();
  const apiToken = (Deno.env.get("CLOUDFLARE_TURN_API_TOKEN") || "").trim();
  if (!keyId || !apiToken) return null;

  const endpoint = `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiToken}`,
      "Content-Type": "application/json",
      "Accept": "application/json"
    },
    body: JSON.stringify({ ttl: 86400 })
  });

  if (!response.ok) {
    throw new Error(`Cloudflare TURN returned HTTP ${response.status}`);
  }

  const data = await response.json();
  const servers = Array.isArray(data?.iceServers)
    ? data.iceServers
    : (data?.iceServers ? [data.iceServers] : []);

  const valid = servers.filter((s: RTCIceServer) => Boolean(s?.urls));
  return valid.length ? valid : null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  // 1. Prefer Cloudflare Realtime TURN (free 1 TB/month, works across mobile/Wi-Fi/strict NATs)
  try {
    const cfServers = await fetchCloudflareTurnServers();
    if (cfServers) {
      return json({
        iceServers: [...DEFAULT_STUN_SERVERS, ...cfServers],
        relayEnabled: true,
        provider: "cloudflare"
      });
    }
  } catch (err) {
    console.error("Cloudflare TURN error:", err);
  }

  // 2. Fallback to generic custom TURN server (e.g. self-hosted coturn, Xirsys, ExpressTURN, Twilio)
  const customTurn = parseCustomTurnServers();
  if (customTurn.length) {
    return json({
      iceServers: [...DEFAULT_STUN_SERVERS, ...customTurn],
      relayEnabled: true,
      provider: "custom"
    });
  }

  // 3. Graceful STUN-only fallback (no 503 error — works on same Wi-Fi & standard home NATs)
  return json({
    iceServers: DEFAULT_STUN_SERVERS,
    relayEnabled: false,
    provider: "stun-only",
    note: "Add CLOUDFLARE_TURN_KEY_ID & CLOUDFLARE_TURN_API_TOKEN (or TURN_URLS, TURN_USERNAME, TURN_CREDENTIAL) in Supabase Secrets for guaranteed relay across strict firewalls and mobile networks."
  });
});
