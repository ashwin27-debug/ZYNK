import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const authorization = req.headers.get("Authorization");
    if (!authorization?.startsWith("Bearer ")) return json({ error: "Sign in to start a call." }, 401);

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const appName = Deno.env.get("METERED_APP_NAME");
    const secretKey = Deno.env.get("METERED_SECRET_KEY");
    if (!appName || !secretKey) return json({ error: "Metered is not configured. Add METERED_APP_NAME and METERED_SECRET_KEY to Supabase Function Secrets." }, 503);
    if (!serviceKey) return json({ error: "Supabase server configuration is incomplete." }, 503);

    const token = authorization.slice(7);
    const authClient = createClient(supabaseUrl, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: authData, error: authError } = await authClient.auth.getUser(token);
    if (authError || !authData.user) return json({ error: "Your session is invalid. Sign in again." }, 401);
    const user = authData.user;

    const body = await req.json().catch(() => ({}));
    const callId = String(body.callId || "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(callId)) {
      return json({ error: "Invalid call request." }, 400);
    }

    const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: call, error: callError } = await admin
      .from("call_sessions")
      .select("id,conversation_id,started_by,call_type,status")
      .eq("id", callId)
      .maybeSingle();
    if (callError || !call) return json({ error: "This call could not be found." }, 404);
    if (!["ringing", "accepted"].includes(call.status)) return json({ error: "This call is no longer active." }, 409);

    const { data: membership, error: memberError } = await admin
      .from("conversation_members")
      .select("user_id")
      .eq("conversation_id", call.conversation_id);
    if (memberError) return json({ error: "Could not verify chat membership." }, 500);
    const memberIds = (membership || []).map((row: { user_id: string }) => row.user_id);
    if (!memberIds.includes(user.id) || !memberIds.includes(call.started_by)) {
      return json({ error: "You are not allowed to join this call." }, 403);
    }
    if (memberIds.length !== 2) return json({ error: "Metered calls are currently available in one-to-one chats only." }, 400);

    const { data: profile } = await admin
      .from("profiles")
      .select("username,display_name")
      .eq("id", user.id)
      .maybeSingle();
    const displayName = String(profile?.display_name || profile?.username || "ZYNK member").slice(0, 80);
    const roomName = "zynk-" + callId.replaceAll("-", "");
    const baseUrl = "https://" + appName + ".metered.live";
    const secretParam = "?secretKey=" + encodeURIComponent(secretKey);
    const expireUnixSec = Math.floor(Date.now() / 1000) + 3 * 60 * 60;

    const roomCheck = await fetch(baseUrl + "/api/v1/room/" + roomName + secretParam, {
      headers: { Accept: "application/json" },
    });
    if (!roomCheck.ok) {
      const roomResponse = await fetch(baseUrl + "/api/v1/room" + secretParam, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({
          roomName,
          privacy: "private",
          maxParticipants: 2,
          autoJoin: true,
          showInviteBox: false,
          enableChat: false,
          enableScreenSharing: false,
          joinVideoOn: call.call_type === "video",
          joinAudioOn: true,
          enableRecording: false,
          recordRoom: false,
          expireUnixSec,
          ejectAtRoomExp: true,
        }),
      });
      if (!roomResponse.ok && roomResponse.status !== 409) {
        const detail = await roomResponse.text();
        console.error("Metered room creation failed:", roomResponse.status, detail.slice(0, 300));
        return json({ error: "Metered could not create a private call room. Check your Metered app settings." }, 502);
      }
    }

    const tokenResponse = await fetch(baseUrl + "/api/v1/token" + secretParam, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({
        roomName,
        name: displayName,
        externalUserId: user.id,
        expireUnixSec,
        joinAudioOn: true,
        joinVideoOn: call.call_type === "video",
        disableScreenSharing: true,
      }),
    });
    const tokenData = await tokenResponse.json().catch(() => ({}));
    if (!tokenResponse.ok || !tokenData.token) {
      console.error("Metered token request failed:", tokenResponse.status);
      return json({ error: "Could not authorize this participant for the private call room." }, 502);
    }

    return json({
      roomURL: appName + ".metered.live/" + roomName,
      accessToken: tokenData.token,
      name: displayName,
      callType: call.call_type,
    });
  } catch (error) {
    console.error("metered-call-access error:", error);
    return json({ error: "Could not prepare the secure call room. Please try again." }, 500);
  }
});