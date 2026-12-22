import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store"
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405, headers: corsHeaders });
  }

  const appName = Deno.env.get("METERED_APP_NAME");
  const apiKey = Deno.env.get("METERED_API_KEY");
  if (!appName || !apiKey) {
    return new Response(JSON.stringify({ error: "TURN relay is not configured." }), { status: 503, headers: corsHeaders });
  }
  if (!/^[a-z0-9-]+$/i.test(appName)) {
    return new Response(JSON.stringify({ error: "Invalid TURN provider app name." }), { status: 500, headers: corsHeaders });
  }

  try {
    const url = new URL(`https://${appName}.metered.live/api/v1/turn/credentials`);
    url.searchParams.set("apiKey", apiKey);
    const upstream = await fetch(url, { headers: { "Accept": "application/json" } });
    if (!upstream.ok) {
      return new Response(JSON.stringify({ error: "TURN provider could not issue relay credentials." }), { status: 502, headers: corsHeaders });
    }
    const iceServers = await upstream.json();
    if (!Array.isArray(iceServers) || !iceServers.some((server) => server?.urls)) {
      return new Response(JSON.stringify({ error: "TURN provider returned invalid ICE server data." }), { status: 502, headers: corsHeaders });
    }
    return new Response(JSON.stringify({ iceServers }), { status: 200, headers: corsHeaders });
  } catch {
    return new Response(JSON.stringify({ error: "Could not reach the TURN provider. Please retry." }), { status: 502, headers: corsHeaders });
  }
});