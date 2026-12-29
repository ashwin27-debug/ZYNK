import { supabase } from "./supabase.js";

const $ = (id) => document.getElementById(id);
const state = {
  user: null, profile: null, conversations: [], activeId: null,
  activeChannel: null, callChannel: null,
  pc: null, localStream: null, remoteStream: null,
  pendingCandidates: [], seenCandidates: new Set(),
  call: null, callType: null, incomingCall: null, callBusy: false,
  facingMode: "user", micMuted: false, camOff: false,
  iceRestartTimer: null, iceRestartAttempts: 0, relayEnabled: false,
  wssChannel: null, wssActive: false, wssFallbackTimer: null, wssVideoTimer: null,
  wssAudioCtx: null, wssAudioSource: null, wssAudioProc: null, wssAudioAccum: [],
  wssNextPlayTime: 0, wssOffscreen: null,
  callRingTimer: null, callDurationTimer: null, callStartedAt: 0,
  ringAudioCtx: null, ringBeepTimer: null,
  feedMode: "posts", stories: [], savedPostIds: [], reactionsByMsg: {}
};
let userSearchTimer;

const SOCIAL_BUCKET = "zynk-social-media";
const mediaAllowed = ["image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4", "video/webm"];
const mediaKind = (file) => file.type.startsWith("image/") ? "image" : "video";
const initials = (name = "Z") => (name || "Z").trim().slice(0, 1).toUpperCase() || "Z";
const escapeHtml = (value = "") => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const profileName = (p) => p?.display_name || p?.username || "ZYNK member";
const avatarMarkup = (p) => p?.avatar_url ? `<img src="${escapeHtml(p.avatar_url)}" alt="">` : escapeHtml(initials(profileName(p)));
const formatTime = (value) => new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const formatDate = (value) => {
  const d = new Date(value);
  return d.toLocaleDateString([], { month: "short", day: "numeric" }) + " · " + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

let toastTimer;
function toast(message) {
  const el = $("toast");
  if (!el) return;
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
}

/* Theme (Light default, persistent Dark mode) */
function applyTheme(dark) {
  document.body.classList.toggle("theme-dark", dark);
  const label = $("theme-toggle")?.querySelector("b");
  if (label) label.textContent = dark ? "Light mode" : "Dark mode";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#000000" : "#ffffff");
  try { localStorage.setItem("zynk-theme", dark ? "dark" : "light"); } catch {}
}
applyTheme(localStorage.getItem("zynk-theme") === "dark");
$("theme-toggle")?.addEventListener("click", () => applyTheme(!document.body.classList.contains("theme-dark")));
$("theme-toggle-m")?.addEventListener("click", () => applyTheme(!document.body.classList.contains("theme-dark")));

function setCallButtons(enabled) {
  if ($("audio-call")) $("audio-call").disabled = !enabled;
  if ($("video-call")) $("video-call").disabled = !enabled;
}
function conversationLabel(c) {
  if (c.is_group) return c.title || "Group conversation";
  const other = (c.conversation_members || []).find((m) => m.user_id !== state.user.id)?.profiles;
  return profileName(other);
}
function conversationPeer(c) {
  return (c?.conversation_members || []).find((m) => m.user_id !== state.user.id)?.profiles || null;
}

/* Init */
async function init() {
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error || !session) { location.replace("./login.html"); return; }
  state.user = session.user;
  const { data: profile } = await supabase.from("profiles").select("*").eq("id", state.user.id).maybeSingle();
  state.profile = profile;

  const handle = profile?.username ? "@" + profile.username : state.user.email;
  if ($("my-identity")) $("my-identity").textContent = profileName(profile);
  if ($("my-handle")) $("my-handle").textContent = handle;
  if ($("composer-avatar")) $("composer-avatar").innerHTML = avatarMarkup(profile);
  if ($("header-avatar")) $("header-avatar").innerHTML = avatarMarkup(profile);
  if ($("aside-avatar")) $("aside-avatar").innerHTML = avatarMarkup(profile);

  await Promise.all([loadConversations(), loadFeed(), loadStories(), loadCreatorSnapshot()]);

  const params = new URLSearchParams(location.search);
  const requestedUser = params.get("user");
  if (requestedUser) await startConversation([requestedUser], null);

  renderDailyPulse();
  subscribeIncomingCalls();
  subscribeSocialUpdates();
}

/* Conversations */
async function loadConversations() {
  const { data, error } = await supabase.from("conversation_members")
    .select("conversation_id,role,conversations(id,title,is_group,created_at,conversation_members(user_id,profiles(id,username,display_name,avatar_url)))")
    .eq("user_id", state.user.id);
  if (error) { toast("Could not load chats: " + error.message); return; }
  state.conversations = (data || []).map((x) => x.conversations).filter(Boolean);
  renderConversations();
}

function renderConversations() {
  const list = $("conversation-list");
  if (!list) return;
  if (!state.conversations.length) {
    list.innerHTML = '<p class="empty">No chats yet. Search a username above to start.</p>';
    return;
  }
  list.innerHTML = state.conversations.map((c) => {
    const peer = conversationPeer(c);
    const label = conversationLabel(c);
    return `<button class="conversation-item ${state.activeId === c.id ? "active" : ""}" data-id="${c.id}" type="button">
      <div class="avatar">${c.is_group ? "👥" : avatarMarkup(peer)}</div>
      <div><strong>${escapeHtml(label)}</strong><small>${c.is_group ? "Group chat" : "@" + escapeHtml(peer?.username || "member")}</small></div>
    </button>`;
  }).join("");
  list.querySelectorAll("[data-id]").forEach((b) => b.addEventListener("click", () => openConversation(b.dataset.id)));
}

async function openConversation(id) {
  state.activeId = id;
  const c = state.conversations.find((x) => x.id === id);
  if (!c) return;
  const peer = conversationPeer(c);
  if ($("peer-name")) $("peer-name").textContent = conversationLabel(c);
  if ($("peer-status")) $("peer-status").textContent = c.is_group ? "Group conversation" : (peer?.username ? "@" + peer.username : "Direct message");
  if ($("peer-avatar")) $("peer-avatar").innerHTML = c.is_group ? "👥" : avatarMarkup(peer);
  if ($("message-input")) $("message-input").disabled = false;
  if ($("send-button")) $("send-button").disabled = false;
  setCallButtons(!c.is_group && !!peer);
  renderConversations();

  const msgBox = $("messages");
  if (msgBox) msgBox.innerHTML = '<p class="empty">Loading messages…</p>';
  if (state.activeChannel) { await supabase.removeChannel(state.activeChannel); state.activeChannel = null; }

  const { data, error } = await supabase.from("messages")
    .select("id,conversation_id,sender_id,body,media_url,media_type,created_at,edited_at,deleted_at,sender:profiles!messages_sender_id_fkey(id,username,display_name,avatar_url)")
    .eq("conversation_id", id).order("created_at", { ascending: true }).limit(100);
  if (error) { toast("Could not load messages: " + error.message); return; }

  const msgs = data || [];
  state.reactionsByMsg = {};
  if (msgs.length) {
    const { data: reacts } = await supabase.from("message_reactions").select("message_id,user_id,reaction").in("message_id", msgs.map((m) => m.id));
    (reacts || []).forEach((r) => {
      state.reactionsByMsg[r.message_id] = state.reactionsByMsg[r.message_id] || [];
      state.reactionsByMsg[r.message_id].push(r);
    });
  }

  renderMessages(msgs);

  state.activeChannel = supabase.channel("chat-messages-" + id)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: "conversation_id=eq." + id }, (payload) => {
      if (payload.new.sender_id !== state.user.id) appendMessage(payload.new);
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "message_reactions" }, () => {
      if (state.activeId === id) openConversation(id);
    })
    .subscribe();

  await supabase.from("conversation_members").update({ last_read_at: new Date().toISOString() }).eq("conversation_id", id).eq("user_id", state.user.id);
}

function renderMessages(messages) {
  const box = $("messages");
  if (!box) return;
  box.innerHTML = "";
  if (!messages.length) {
    box.innerHTML = '<div class="welcome"><div class="welcome-mark">Z</div><h1>Say hello</h1><p>Start the conversation or tap the video icon to call.</p></div>';
    return;
  }
  messages.forEach((m) => appendMessage(m, false));
  box.scrollTop = box.scrollHeight;
}

async function mediaUrl(path) {
  const { data, error } = await supabase.storage.from("zynk-chat-media").createSignedUrl(path, 3600);
  return error ? null : data?.signedUrl;
}

async function toggleReaction(messageId, emoji) {
  const list = state.reactionsByMsg[messageId] || [];
  const exists = list.some((r) => r.user_id === state.user.id && r.reaction === emoji);
  const res = exists
    ? await supabase.from("message_reactions").delete().eq("message_id", messageId).eq("user_id", state.user.id).eq("reaction", emoji)
    : await supabase.from("message_reactions").insert({ message_id: messageId, user_id: state.user.id, reaction: emoji });
  if (res.error) { toast("Could not update reaction."); return; }
  if (state.activeId) openConversation(state.activeId);
}

async function deleteMessage(messageId) {
  if (!confirm("Delete this message?")) return;
  const { error } = await supabase.from("messages").update({ deleted_at: new Date().toISOString(), body: null }).eq("id", messageId).eq("sender_id", state.user.id);
  if (error) { toast("Could not delete message: " + error.message); return; }
  toast("Message deleted.");
  if (state.activeId) openConversation(state.activeId);
}

async function appendMessage(m, scroll = true) {
  const box = $("messages");
  if (!box) return;
  box.querySelector(".welcome")?.remove();
  if (box.querySelector(`[data-message="${m.id}"]`)) return;

  const mine = m.sender_id === state.user.id;
  const row = document.createElement("div");
  row.className = "message-row" + (mine ? " mine" : "");
  row.dataset.message = m.id;

  const bubble = document.createElement("div");
  bubble.className = "bubble";
  if (m.deleted_at) {
    bubble.textContent = "Message deleted";
    bubble.style.fontStyle = "italic";
    bubble.style.opacity = "0.7";
  } else {
    if (m.media_url) {
      const url = await mediaUrl(m.media_url);
      if (url) {
        if (m.media_type === "image") { const img = document.createElement("img"); img.src = url; img.alt = "Shared image"; bubble.appendChild(img); }
        else if (m.media_type === "video") { const vid = document.createElement("video"); vid.src = url; vid.controls = true; vid.playsInline = true; bubble.appendChild(vid); }
        else { const a = document.createElement("a"); a.href = url; a.target = "_blank"; a.rel = "noopener"; a.textContent = "Open attachment ↗"; a.style.textDecoration = "underline"; bubble.appendChild(a); }
      }
    }
    if (m.body) { const t = document.createElement("div"); t.textContent = m.body; bubble.appendChild(t); }
  }
  row.appendChild(bubble);

  // Reactions display
  const reacts = state.reactionsByMsg[m.id] || [];
  if (reacts.length) {
    const grouped = {};
    reacts.forEach((r) => { grouped[r.reaction] = (grouped[r.reaction] || 0) + 1; });
    const rp = document.createElement("div");
    rp.className = "react-pills";
    rp.innerHTML = Object.entries(grouped).map(([emo, cnt]) => `<span class="react-pill">${escapeHtml(emo)}${cnt > 1 ? " " + cnt : ""}</span>`).join("");
    row.appendChild(rp);
  }

  // Meta + Quick Reaction Tools
  const meta = document.createElement("div");
  meta.className = "msg-meta";
  meta.innerHTML = `<span>${escapeHtml(mine ? "You" : profileName(m.sender))} · ${formatTime(m.created_at)}</span>`;
  if (!m.deleted_at) {
    const tools = document.createElement("span");
    tools.className = "msg-tools";
    ["❤️", "😂", "🔥"].forEach((emo) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "react-btn";
      btn.textContent = emo;
      btn.addEventListener("click", () => toggleReaction(m.id, emo));
      tools.appendChild(btn);
    });
    if (mine) {
      const del = document.createElement("button");
      del.type = "button";
      del.className = "react-btn";
      del.title = "Delete message";
      del.textContent = "🗑";
      del.addEventListener("click", () => deleteMessage(m.id));
      tools.appendChild(del);
    }
    meta.appendChild(tools);
  }
  row.appendChild(meta);
  box.appendChild(row);
  if (scroll) box.scrollTop = box.scrollHeight;

  if (!mine) {
    await supabase.from("message_receipts").upsert(
      { message_id: m.id, user_id: state.user.id, delivered_at: new Date().toISOString(), read_at: new Date().toISOString() },
      { onConflict: "message_id,user_id" }
    );
  }
}

async function sendMessage(event) {
  event.preventDefault();
  if (!state.activeId) return;
  const input = $("message-input"), file = $("attachment")?.files?.[0], body = input.value.trim();
  if (!body && !file) return;
  $("send-button").disabled = true;
  let media_url = null, media_type = null;
  try {
    if (file) {
      const allowed = ["image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4", "video/webm", "application/pdf"];
      if (!allowed.includes(file.type)) throw new Error("Unsupported file type.");
      if (file.size > 20 * 1024 * 1024) throw new Error("Choose a file smaller than 20 MB.");
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const path = state.activeId + "/" + crypto.randomUUID() + "-" + safeName;
      const { error } = await supabase.storage.from("zynk-chat-media").upload(path, file, { upsert: false, contentType: file.type });
      if (error) throw error;
      media_url = path;
      media_type = file.type.startsWith("image/") ? "image" : file.type.startsWith("video/") ? "video" : "file";
    }
    const { data, error } = await supabase.from("messages")
      .insert({ conversation_id: state.activeId, sender_id: state.user.id, body: body || null, media_url, media_type })
      .select("id,conversation_id,sender_id,body,media_url,media_type,created_at").single();
    if (error) throw error;
    input.value = "";
    if ($("attachment")) $("attachment").value = "";
    if ($("attachment-name")) $("attachment-name").textContent = "";
    await appendMessage(data);
  } catch (error) {
    toast(error.message || "Message could not be sent.");
  } finally {
    $("send-button").disabled = false;
    input.focus();
  }
}

/* Search & Start Chat */
async function searchUsers(query) {
  const box = $("search-results") || $("user-results");
  if (!box) return;
  const term = query.trim().replace(/^@/, "");
  if (!term) { box.hidden = true; box.innerHTML = ""; return; }
  box.hidden = false;
  if (term.length < 2) { box.innerHTML = '<p class="search-empty">Type at least 2 characters…</p>'; return; }
  box.innerHTML = '<p class="search-empty">Searching…</p>';
  try {
    const [byU, byN] = await Promise.all([
      supabase.from("profiles").select("id,username,display_name,avatar_url").ilike("username", "%" + term + "%").limit(10),
      supabase.from("profiles").select("id,username,display_name,avatar_url").ilike("display_name", "%" + term + "%").limit(10)
    ]);
    if (byU.error) throw byU.error;
    if (byN.error) throw byN.error;
    const unique = new Map();
    [...(byU.data || []), ...(byN.data || [])].forEach((p) => { if (p.id !== state.user.id) unique.set(p.id, p); });
    const results = [...unique.values()].slice(0, 12);
    if (!results.length) { box.innerHTML = '<p class="search-empty">No matching accounts found.</p>'; return; }
    box.innerHTML = results.map((p) => `
      <article class="user-result-card">
        <div class="user-result-person">
          <div class="avatar">${avatarMarkup(p)}</div>
          <div class="user-result-copy"><strong>${escapeHtml(profileName(p))}</strong><small>@${escapeHtml(p.username || "member")}</small></div>
        </div>
        <div class="search-result-actions">
          <a class="user-profile-btn" href="profile.html?id=${encodeURIComponent(p.id)}">Profile</a>
          <button class="user-message-btn" type="button" data-user="${escapeHtml(p.id)}">Message</button>
        </div>
      </article>`).join("");
    box.querySelectorAll("[data-user]").forEach((btn) => btn.addEventListener("click", () => {
      if (document.body.dataset.view === "home") { location.href = "chat.html?user=" + encodeURIComponent(btn.dataset.user); }
      else { startConversation([btn.dataset.user], null); box.hidden = true; }
    }));
  } catch (error) {
    box.innerHTML = '<p class="search-empty">Could not search accounts. Please try again.</p>';
  }
}

async function startConversation(memberIds, title) {
  const ids = [...new Set([state.user.id, ...memberIds])];
  const { data, error } = await supabase.rpc("create_conversation", { p_member_ids: ids, p_title: title || null });
  if (error) { toast("Could not create chat: " + error.message); return; }
  if ($("user-search")) $("user-search").value = "";
  if ($("search-results")) $("search-results").hidden = true;
  await loadConversations();
  await openConversation(data);
}

/* Styled Group Modal */
function openGroupModal() { $("group-modal") ? ($("group-modal").hidden = false) : null; }
function closeGroupModal() { if ($("group-modal")) $("group-modal").hidden = true; }
$("new-group")?.addEventListener("click", openGroupModal);
$("group-cancel")?.addEventListener("click", closeGroupModal);
$("group-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const title = $("group-title").value.trim() || "ZYNK Group";
  const names = $("group-members").value.split(",").map((x) => x.trim().replace(/^@/, "").toLowerCase()).filter(Boolean);
  if (names.length < 2) { toast("Add at least two other usernames."); return; }
  const { data, error } = await supabase.from("profiles").select("id,username").in("username", names);
  if (error) { toast(error.message); return; }
  if ((data || []).length < 2) { toast("Could not find at least two valid usernames."); return; }
  closeGroupModal();
  e.target.reset();
  await startConversation(data.map((x) => x.id), title);
});

/* Audio & Video Calling (Native Cross-Network WebRTC + Supabase Signaling) */
const FALLBACK_STUN_SERVERS = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
  { urls: ["stun:stun2.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }
];

function startRingTone() {
  stopRingTone();
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    state.ringAudioCtx = new Ctx();
    const beep = () => {
      if (!state.ringAudioCtx) return;
      const osc = state.ringAudioCtx.createOscillator();
      const gain = state.ringAudioCtx.createGain();
      osc.type = "sine";
      osc.frequency.value = 520;
      gain.gain.setValueAtTime(0.0001, state.ringAudioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.08, state.ringAudioCtx.currentTime + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, state.ringAudioCtx.currentTime + 0.45);
      osc.connect(gain); gain.connect(state.ringAudioCtx.destination);
      osc.start(); osc.stop(state.ringAudioCtx.currentTime + 0.48);
    };
    beep();
    state.ringBeepTimer = setInterval(beep, 1800);
  } catch {}
}
function stopRingTone() {
  clearInterval(state.ringBeepTimer); state.ringBeepTimer = null;
  try { state.ringAudioCtx?.close(); } catch {}
  state.ringAudioCtx = null;
}
function startCallTimer() {
  if (state.callDurationTimer) return;
  state.callStartedAt = Date.now();
  const tick = () => {
    const s = Math.floor((Date.now() - state.callStartedAt) / 1000);
    const mm = String(Math.floor(s / 60)).padStart(2, "0");
    const ss = String(s % 60).padStart(2, "0");
    if ($("call-timer")) $("call-timer").textContent = `● Live · ${mm}:${ss}`;
  };
  tick();
  state.callDurationTimer = setInterval(tick, 1000);
}
function stopCallTimer() {
  clearInterval(state.callDurationTimer); state.callDurationTimer = null;
  if ($("call-timer")) $("call-timer").textContent = "";
}

function setConnBadge(text, variant = "") {
  const el = $("call-conn-badge");
  if (!el) return;
  if (!text) { el.hidden = true; return; }
  el.textContent = text;
  el.className = "call-conn-badge" + (variant ? " " + variant : "");
  el.hidden = false;
}

function updateCallButtons() {
  const muteBtn = $("mute-call"), camBtn = $("camera-call"), flipBtn = $("flip-call"), fitBtn = $("fit-call");
  const hasCall = Boolean(state.localStream);
  const isVideo = state.callType === "video";
  if (muteBtn) {
    muteBtn.hidden = !hasCall;
    muteBtn.classList.toggle("is-off", state.micMuted);
    muteBtn.setAttribute("aria-pressed", String(state.micMuted));
    muteBtn.setAttribute("aria-label", state.micMuted ? "Unmute microphone" : "Mute microphone");
  }
  if (camBtn) {
    camBtn.hidden = !hasCall || !isVideo;
    camBtn.classList.toggle("is-off", state.camOff);
    camBtn.setAttribute("aria-pressed", String(state.camOff));
    camBtn.setAttribute("aria-label", state.camOff ? "Turn camera on" : "Turn camera off");
  }
  if (flipBtn) {
    flipBtn.hidden = !hasCall || !isVideo;
  }
  if (fitBtn) {
    fitBtn.hidden = !hasCall || !isVideo;
    const isContain = $("rtc-call-stage")?.dataset.fit === "contain";
    fitBtn.title = isContain ? "Fill screen" : "Fit full face";
    fitBtn.setAttribute("aria-label", isContain ? "Fill screen" : "Fit full face");
  }
  const localVideo = $("local-video");
  if (localVideo) {
    localVideo.classList.toggle("camera-off", state.camOff);
    localVideo.classList.toggle("mirrored", state.facingMode === "user");
  }
}

function applyAutoFit() {
  const stage = $("rtc-call-stage");
  if (!stage || !stage.clientWidth || !stage.clientHeight) return;
  const isWss = stage.dataset.transport === "wss";
  const rv = $("remote-video"), rc = $("remote-canvas");
  const w = isWss ? rc?.width : rv?.videoWidth;
  const h = isWss ? rc?.height : rv?.videoHeight;
  if (!w || !h) return;
  const videoAspect = w / h;
  const stageAspect = stage.clientWidth / stage.clientHeight;
  const mismatch = Math.max(videoAspect / stageAspect, stageAspect / videoAspect);
  stage.dataset.fit = mismatch > 1.4 ? "contain" : "cover";
  updateCallButtons();
}

function toggleVideoFit() {
  const stage = $("rtc-call-stage");
  if (!stage) return;
  stage.dataset.fit = stage.dataset.fit === "contain" ? "cover" : "contain";
  updateCallButtons();
}

async function fetchIceConfig() {
  try {
    const { data, error } = await supabase.functions.invoke("turn-credentials", { body: {} });
    if (!error && Array.isArray(data?.iceServers) && data.iceServers.length) {
      state.relayEnabled = Boolean(data.relayEnabled);
      return { iceServers: data.iceServers, relayEnabled: state.relayEnabled, provider: data.provider || "custom" };
    }
  } catch {}
  state.relayEnabled = false;
  return { iceServers: FALLBACK_STUN_SERVERS, relayEnabled: false, provider: "stun-only" };
}

async function getLocalMedia(type, facingMode = "user") {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Your browser does not support camera/microphone calling. Open ZYNK over HTTPS in Chrome, Safari, or Edge.");
  }
  const constraints = {
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: type === "video"
      ? { facingMode: { ideal: facingMode }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } }
      : false
  };
  try {
    return await navigator.mediaDevices.getUserMedia(constraints);
  } catch (err) {
    if (type === "video" && (err?.name === "OverconstrainedError" || err?.name === "NotFoundError")) {
      try { return await navigator.mediaDevices.getUserMedia({ audio: true, video: true }); } catch {}
    }
    throw new Error(type === "video"
      ? "Allow camera and microphone access in your browser to start a video call."
      : "Allow microphone access in your browser to start an audio call.");
  }
}

function attachLocalStream(stream) {
  state.localStream = stream;
  const lv = $("local-video");
  if (lv) {
    lv.srcObject = stream;
    lv.muted = true;
    lv.play().catch(() => {});
  }
  updateCallButtons();
}

function setRemotePlaceholder(peer, text) {
  if ($("remote-avatar")) $("remote-avatar").innerHTML = avatarMarkup(peer);
  if ($("remote-status-text")) $("remote-status-text").textContent = text;
}

async function detectConnectionRoute(pc) {
  try {
    const stats = await pc.getStats();
    let activePair = null;
    stats.forEach((report) => {
      if (report.type === "transport" && report.selectedCandidatePairId) {
        activePair = stats.get(report.selectedCandidatePairId);
      }
      if (!activePair && report.type === "candidate-pair" && report.nominated && report.state === "succeeded") {
        activePair = report;
      }
    });
    if (!activePair) return;
    const local = stats.get(activePair.localCandidateId);
    const remote = stats.get(activePair.remoteCandidateId);
    const isRelay = local?.candidateType === "relay" || remote?.candidateType === "relay";
    if (isRelay) {
      setConnBadge("Relayed (TURN)", "relay");
      if ($("call-subtitle")) $("call-subtitle").textContent = "Connected across networks via encrypted relay.";
    } else {
      setConnBadge("P2P Direct", "connected");
      if ($("call-subtitle")) $("call-subtitle").textContent = "Connected directly peer-to-peer.";
    }
  } catch {}
}

/* Free Cross-Network HTTPS/WSS Relay Fallback (Supabase Realtime Broadcast, port 443) */
const WSS_SAMPLE_RATE = 12000;
const WSS_AUDIO_CHUNK = 2048; // ~170ms @ 12kHz (~5.8 msg/s)
const WSS_VIDEO_INTERVAL = 170; // ~5.8 fps (~11.6 msg/s total with audio)

function downsampleToInt16(input, inRate) {
  const ratio = inRate / WSS_SAMPLE_RATE;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outLen);
  let pos = 0;
  for (let i = 0; i < outLen; i++) {
    const next = Math.min(input.length, Math.round((i + 1) * ratio));
    let sum = 0, count = 0;
    for (let j = pos; j < next; j++) { sum += input[j]; count++; }
    pos = next;
    const sample = count ? sum / count : 0;
    out[i] = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
  }
  return out;
}

function int16ToBase64(i16) {
  const bytes = new Uint8Array(i16.buffer, i16.byteOffset, i16.byteLength);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function base64ToInt16(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Int16Array(bytes.buffer);
}

function ensureWssAudioCtx() {
  if (!state.wssAudioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try { state.wssAudioCtx = new Ctx(); } catch { return null; }
  }
  if (state.wssAudioCtx.state === "suspended") {
    state.wssAudioCtx.resume().catch(() => {});
  }
  return state.wssAudioCtx;
}

function playWssAudioChunk(b64) {
  const ctx = ensureWssAudioCtx();
  if (!ctx || !b64) return;
  try {
    const i16 = base64ToInt16(b64);
    if (!i16.length) return;
    const buffer = ctx.createBuffer(1, i16.length, WSS_SAMPLE_RATE);
    const ch = buffer.getChannelData(0);
    for (let i = 0; i < i16.length; i++) ch[i] = i16[i] / 32768;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    const now = ctx.currentTime;
    if (state.wssNextPlayTime < now || state.wssNextPlayTime - now > 0.5) {
      state.wssNextPlayTime = now + 0.1;
    }
    src.start(state.wssNextPlayTime);
    state.wssNextPlayTime += buffer.duration;
  } catch {}
}

function renderWssVideoFrame(dataUrl) {
  const stage = $("rtc-call-stage"), rc = $("remote-canvas");
  if (!rc || !dataUrl) return;
  const img = new Image();
  img.onload = () => {
    if (!state.call || !state.wssActive) return;
    if (rc.width !== img.width || rc.height !== img.height) {
      rc.width = img.width;
      rc.height = img.height;
    }
    const ctx = rc.getContext("2d");
    if (ctx) ctx.drawImage(img, 0, 0, rc.width, rc.height);
    if (stage) {
      stage.dataset.transport = "wss";
      stage.dataset.remote = "live";
      applyAutoFit();
    }
  };
  img.src = dataUrl;
}

function joinWssRelayChannel(callId) {
  leaveWssRelayChannel();
  const ch = supabase.channel("call-relay-" + callId, {
    config: { broadcast: { self: false, ack: false } }
  });
  ch.on("broadcast", { event: "ctl" }, ({ payload }) => {
    if (!state.call || state.call.id !== callId) return;
    if (payload?.type === "ready" && !state.wssActive) {
      startWssRelay(false);
    } else if (payload?.type === "cam-off" && state.wssActive) {
      const stage = $("rtc-call-stage");
      if (stage) stage.dataset.remote = "waiting";
      if ($("remote-status-text")) $("remote-status-text").textContent = "Camera off";
    }
  });
  ch.on("broadcast", { event: "v" }, ({ payload }) => {
    if (!state.call || state.call.id !== callId) return;
    if (!state.wssActive) startWssRelay(false);
    if (payload?.d) renderWssVideoFrame(payload.d);
  });
  ch.on("broadcast", { event: "a" }, ({ payload }) => {
    if (!state.call || state.call.id !== callId) return;
    if (!state.wssActive) startWssRelay(false);
    if (payload?.d) playWssAudioChunk(payload.d);
  });
  ch.subscribe();
  state.wssChannel = ch;
}

function leaveWssRelayChannel() {
  stopWssRelay(true);
  if (state.wssChannel) {
    try { supabase.removeChannel(state.wssChannel); } catch {}
    state.wssChannel = null;
  }
}

function scheduleWssFallback(delayMs = 5500) {
  clearTimeout(state.wssFallbackTimer);
  if (state.relayEnabled || state.wssActive) return;
  const callId = state.call?.id;
  if (!callId) return;
  state.wssFallbackTimer = setTimeout(() => {
    if (!state.call || state.call.id !== callId || state.wssActive) return;
    const ice = state.pc?.iceConnectionState;
    const conn = state.pc?.connectionState;
    if (ice !== "connected" && ice !== "completed" && conn !== "connected") {
      startWssRelay(true);
    }
  }, delayMs);
}

function startWssAudioCapture() {
  if (state.wssAudioProc || !state.localStream) return;
  const audioTracks = state.localStream.getAudioTracks();
  if (!audioTracks.length) return;
  const ctx = ensureWssAudioCtx();
  if (!ctx) return;
  try {
    const audioOnly = new MediaStream([audioTracks[0]]);
    state.wssAudioSource = ctx.createMediaStreamSource(audioOnly);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const zeroGain = ctx.createGain();
    zeroGain.gain.value = 0;
    state.wssAudioAccum = [];
    proc.onaudioprocess = (ev) => {
      if (!state.wssActive || state.micMuted || !state.wssChannel) return;
      const pcm = downsampleToInt16(ev.inputBuffer.getChannelData(0), ctx.sampleRate);
      for (let i = 0; i < pcm.length; i++) state.wssAudioAccum.push(pcm[i]);
      if (state.wssAudioAccum.length >= WSS_AUDIO_CHUNK) {
        const chunk = Int16Array.from(state.wssAudioAccum.splice(0, WSS_AUDIO_CHUNK));
        state.wssChannel.send({ type: "broadcast", event: "a", payload: { d: int16ToBase64(chunk) } }).catch(() => {});
      }
    };
    state.wssAudioSource.connect(proc);
    proc.connect(zeroGain);
    zeroGain.connect(ctx.destination);
    state.wssAudioProc = { proc, zeroGain };
  } catch {}
}

function startWssVideoCapture() {
  clearInterval(state.wssVideoTimer);
  if (state.callType !== "video") return;
  if (!state.wssOffscreen) state.wssOffscreen = document.createElement("canvas");
  const canvas = state.wssOffscreen;
  const ctx = canvas.getContext("2d");
  state.wssVideoTimer = setInterval(() => {
    if (!state.wssActive || state.camOff || !state.wssChannel) return;
    const lv = $("local-video");
    if (!lv || lv.readyState < 2 || !lv.videoWidth || !lv.videoHeight) return;
    const maxDim = 320;
    const scale = Math.min(1, maxDim / Math.max(lv.videoWidth, lv.videoHeight));
    const w = Math.max(64, Math.round(lv.videoWidth * scale));
    const h = Math.max(64, Math.round(lv.videoHeight * scale));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    ctx.drawImage(lv, 0, 0, w, h);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.5);
    if (dataUrl.length < 180000) {
      state.wssChannel.send({ type: "broadcast", event: "v", payload: { d: dataUrl } }).catch(() => {});
    }
  }, WSS_VIDEO_INTERVAL);
}

function startWssRelay(announce = true) {
  if (!state.call || !state.wssChannel) return;
  const already = state.wssActive;
  state.wssActive = true;
  clearTimeout(state.wssFallbackTimer);
  clearTimeout(state.callRingTimer);
  if ($("call-card")) $("call-card").classList.remove("ringing");
  const stage = $("rtc-call-stage");
  if (stage) stage.dataset.transport = "wss";
  setConnBadge("Relayed (WSS 443)", "relay");
  if ($("call-subtitle")) $("call-subtitle").textContent = "Connected across networks via HTTPS/WSS fallback relay.";
  if ($("remote-status-text")) {
    $("remote-status-text").textContent = state.callType === "audio" ? "Audio connected (WSS Relay)" : "Streaming video over WSS Relay…";
  }
  startCallTimer();
  startWssAudioCapture();
  startWssVideoCapture();
  if (announce && !already) {
    state.wssChannel.send({ type: "broadcast", event: "ctl", payload: { type: "ready" } }).catch(() => {});
  }
}

function stopWssRelay(closeAudio = false) {
  clearTimeout(state.wssFallbackTimer);
  clearInterval(state.wssVideoTimer);
  state.wssVideoTimer = null;
  state.wssActive = false;
  state.wssAudioAccum = [];
  if (state.wssAudioProc) {
    try { state.wssAudioSource?.disconnect(); } catch {}
    try { state.wssAudioProc.proc?.disconnect(); } catch {}
    try { state.wssAudioProc.zeroGain?.disconnect(); } catch {}
    state.wssAudioProc = null;
    state.wssAudioSource = null;
  }
  if (closeAudio && state.wssAudioCtx) {
    try { state.wssAudioCtx.close(); } catch {}
    state.wssAudioCtx = null;
  }
  state.wssNextPlayTime = 0;
  const stage = $("rtc-call-stage");
  if (stage && stage.dataset.transport === "wss") stage.dataset.transport = "webrtc";
}

function createPeerConnection(iceServers) {
  const pc = new RTCPeerConnection({
    iceServers,
    iceTransportPolicy: "all",
    iceCandidatePoolSize: 10,
    bundlePolicy: "max-bundle",
    rtcpMuxPolicy: "require"
  });

  state.remoteStream = new MediaStream();
  const rv = $("remote-video");
  const stage = $("rtc-call-stage");
  const markRemoteLive = () => {
    if (!rv || !stage) return;
    if (state.callType === "video" && (rv.videoWidth > 0 || state.remoteStream?.getVideoTracks().some((t) => t.readyState === "live"))) {
      stage.dataset.remote = "live";
      applyAutoFit();
    }
    rv.play().catch(() => {});
  };
  if (rv) {
    rv.srcObject = state.remoteStream;
    rv.onloadedmetadata = markRemoteLive;
    rv.onplaying = markRemoteLive;
    rv.play().catch(() => {});
  }

  if (state.localStream) {
    state.localStream.getTracks().forEach((track) => pc.addTrack(track, state.localStream));
  }

  pc.onicecandidate = (event) => {
    if (!event.candidate || !state.call?.peerId || state.pc !== pc) return;
    const payload = typeof event.candidate.toJSON === "function" ? event.candidate.toJSON() : {
      candidate: event.candidate.candidate,
      sdpMid: event.candidate.sdpMid,
      sdpMLineIndex: event.candidate.sdpMLineIndex
    };
    sendSignal(state.call.peerId, "ice-candidate", payload).catch(() => {});
  };

  pc.ontrack = (event) => {
    const incomingStream = event.streams?.[0];
    if (incomingStream) {
      incomingStream.getTracks().forEach((t) => {
        if (!state.remoteStream.getTracks().some((x) => x.id === t.id)) state.remoteStream.addTrack(t);
      });
    } else if (!state.remoteStream.getTracks().some((x) => x.id === event.track.id)) {
      state.remoteStream.addTrack(event.track);
    }
    if (event.track.kind === "video") {
      event.track.onunmute = markRemoteLive;
      event.track.onended = () => { if (stage) stage.dataset.remote = "waiting"; };
    }
    if (rv) {
      rv.srcObject = state.remoteStream;
      rv.play().catch(() => {});
    }
    if (event.track.kind === "video" && state.callType === "video") {
      markRemoteLive();
    }
    if ($("remote-status-text") && state.callType === "audio") {
      $("remote-status-text").textContent = "Audio connected";
    }
  };

  const handleStateChange = () => {
    if (!state.pc || state.pc !== pc || !state.call) return;
    const ice = pc.iceConnectionState;
    const conn = pc.connectionState;
    if (ice === "connected" || ice === "completed" || conn === "connected") {
      clearTimeout(state.iceRestartTimer);
      clearTimeout(state.wssFallbackTimer);
      state.iceRestartAttempts = 0;
      clearTimeout(state.callRingTimer);
      if (state.wssActive) stopWssRelay(false);
      if ($("call-card")) $("call-card").classList.remove("ringing");
      startCallTimer();
      detectConnectionRoute(pc);
    } else if (ice === "checking" || conn === "connecting") {
      if (!state.wssActive) {
        setConnBadge(state.relayEnabled ? "Connecting (P2P + Relay)…" : "Connecting (auto WSS fallback)…", "");
        if (!state.relayEnabled && $("call-subtitle")) {
          $("call-subtitle").textContent = "Trying direct P2P first — switches to WSS 443 relay automatically if needed.";
        }
      }
    } else if (ice === "disconnected" || conn === "disconnected") {
      if (!state.wssActive) {
        setConnBadge("Reconnecting…", "warn");
        clearTimeout(state.iceRestartTimer);
        state.iceRestartTimer = setTimeout(() => attemptIceRestart(), 3000);
      }
    } else if (ice === "failed" || conn === "failed") {
      if (!state.relayEnabled && state.wssChannel) {
        startWssRelay(true);
      } else if (state.iceRestartAttempts < 2 && state.call?.initiator) {
        setConnBadge("Retrying route…", "warn");
        attemptIceRestart();
      } else {
        setConnBadge("Network blocked", "warn");
        if ($("call-subtitle")) $("call-subtitle").textContent = "Could not reach peer across networks. Please retry.";
      }
    }
  };
  pc.oniceconnectionstatechange = handleStateChange;
  pc.onconnectionstatechange = handleStateChange;

  state.pc = pc;
  return pc;
}

async function attemptIceRestart() {
  const pc = state.pc;
  const activeCall = state.call;
  if (!pc || !activeCall?.initiator || pc.signalingState === "closed" || state.iceRestartAttempts >= 2) return;
  const callId = activeCall.id;
  state.iceRestartAttempts += 1;
  try {
    const offer = await pc.createOffer({ iceRestart: true });
    if (!state.call || state.call.id !== callId || state.pc !== pc || pc.signalingState === "closed") return;
    await pc.setLocalDescription(offer);
    if (!state.call || state.call.id !== callId || state.pc !== pc) return;
    await sendSignal(activeCall.peerId, "offer", {
      sdp: offer.sdp,
      type: offer.type,
      call_type: state.callType,
      restart: true
    });
  } catch {}
}

async function addCandidateSafe(candidate) {
  if (!candidate) return;
  const key = candidate.candidate || JSON.stringify(candidate);
  if (state.seenCandidates.has(key)) return;
  state.seenCandidates.add(key);

  if (state.pc?.remoteDescription?.type) {
    try {
      await state.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {}
  } else {
    state.pendingCandidates.push(candidate);
  }
}

async function flushPendingCandidates() {
  if (!state.pc?.remoteDescription?.type) return;
  const queue = state.pendingCandidates.splice(0, state.pendingCandidates.length);
  for (const c of queue) {
    try { await state.pc.addIceCandidate(new RTCIceCandidate(c)); } catch {}
  }
}

function subscribeIncomingCalls() {
  state.callChannel = supabase.channel("incoming-calls-" + state.user.id)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "call_signals", filter: "recipient_id=eq." + state.user.id }, async (payload) => {
      const signal = payload.new;
      if (signal.signal_type === "offer" && !state.call && !state.incomingCall && !signal.payload?.restart) {
        const { data: call } = await supabase.from("call_sessions").select("id,call_type,conversation_id,started_by,status").eq("id", signal.call_id).maybeSingle();
        if (!call || call.status !== "ringing") return;
        const { data: peer } = await supabase.from("profiles").select("id,username,display_name,avatar_url").eq("id", signal.sender_id).maybeSingle();
        state.incomingCall = { signal, call, peer };
        state.callType = call.call_type;
        if ($("rtc-call-stage")) {
          $("rtc-call-stage").dataset.mode = call.call_type;
          $("rtc-call-stage").dataset.remote = "waiting";
        }
        setRemotePlaceholder(peer, call.call_type === "video" ? "Incoming video call…" : "Incoming audio call…");
        setConnBadge("", "");
        if ($("call-card")) $("call-card").classList.add("ringing");
        if ($("call-title")) $("call-title").textContent = profileName(peer) + " is calling";
        if ($("call-subtitle")) $("call-subtitle").textContent = call.call_type === "video" ? "Incoming HD video call…" : "Incoming audio call…";
        if ($("call-label")) $("call-label").textContent = call.call_type === "video" ? "INCOMING VIDEO CALL" : "INCOMING AUDIO CALL";
        if ($("accept-call")) $("accept-call").hidden = false;
        if ($("end-call")) $("end-call").textContent = "Decline";
        if ($("call-modal")) $("call-modal").hidden = false;
        updateCallButtons();
        startRingTone();
        clearTimeout(state.callRingTimer);
        state.callRingTimer = setTimeout(() => { if (state.incomingCall) declineCall(); }, 35000);
      } else if (state.incomingCall && signal.call_id === state.incomingCall.call.id && (signal.signal_type === "hangup" || signal.signal_type === "decline")) {
        toast("Caller hung up.");
        cleanupCall();
      } else if (state.call && signal.call_id === state.call.id) {
        await handleCallSignal(signal);
      }
    }).subscribe((status) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") toast("Call signaling reconnecting…");
    });
}

async function startCall(type) {
  if (state.call || state.incomingCall || state.callBusy) return;
  const c = state.conversations.find((x) => x.id === state.activeId), peer = conversationPeer(c);
  if (!peer || c?.is_group) { toast("Calls are available in one-to-one chats."); return; }
  state.callBusy = true;
  try {
    state.callType = type;
    state.facingMode = "user";
    state.micMuted = false;
    state.camOff = false;
    state.pendingCandidates = [];
    state.seenCandidates = new Set();
    state.iceRestartAttempts = 0;

    showCall("Calling " + profileName(peer), type === "video" ? "VIDEO CALL" : "AUDIO CALL", peer);
    if ($("end-call")) $("end-call").textContent = "End call";
    if ($("call-card")) $("call-card").classList.add("ringing");
    setConnBadge("Starting media…", "");

    const [stream, iceCfg] = await Promise.all([getLocalMedia(type, state.facingMode), fetchIceConfig()]);
    attachLocalStream(stream);

    const { data: call, error } = await supabase.from("call_sessions")
      .insert({ conversation_id: state.activeId, started_by: state.user.id, call_type: type, status: "ringing" })
      .select("id,conversation_id,call_type,status").single();
    if (error) throw error;
    state.call = { id: call.id, peerId: peer.id, peer, initiator: true };
    joinWssRelayChannel(call.id);

    setConnBadge(iceCfg.relayEnabled ? "Ready (P2P + Relay)" : "Ready (P2P + WSS fallback)", iceCfg.relayEnabled ? "relay" : "");
    const pc = createPeerConnection(iceCfg.iceServers);
    const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: type === "video" });
    await pc.setLocalDescription(offer);
    await sendSignal(peer.id, "offer", { sdp: offer.sdp, type: offer.type, call_type: type });

    if ($("call-subtitle")) $("call-subtitle").textContent = "Ringing " + profileName(peer) + "…";
    setRemotePlaceholder(peer, "Ringing " + profileName(peer) + "…");

    clearTimeout(state.callRingTimer);
    state.callRingTimer = setTimeout(async () => {
      if (state.call?.initiator && !state.callDurationTimer) {
        toast("No answer — call timed out.");
        try {
          await sendSignal(state.call.peerId, "hangup");
          await supabase.from("call_sessions").update({ status: "missed", ended_at: new Date().toISOString() }).eq("id", state.call.id);
        } catch {}
        cleanupCall();
      }
    }, 35000);
  } catch (error) {
    if (state.call?.id) {
      await supabase.from("call_sessions").update({ status: "ended", ended_at: new Date().toISOString() }).eq("id", state.call.id);
    }
    cleanupCall();
    toast("Call error: " + (error.message || "Please try again."));
  } finally {
    state.callBusy = false;
  }
}

async function sendSignal(recipientId, type, payload = null) {
  if (!state.call?.id) throw new Error("No active call.");
  const { error } = await supabase.from("call_signals").insert({
    call_id: state.call.id,
    sender_id: state.user.id,
    recipient_id: recipientId,
    signal_type: type,
    payload
  });
  if (error) throw error;
}

async function handleCallSignal(signal) {
  if (!state.call || signal.call_id !== state.call.id) return;
  if (signal.signal_type === "hangup" || signal.signal_type === "decline") {
    toast(signal.signal_type === "decline" ? "Call declined." : "Call ended.");
    cleanupCall();
    return;
  }
  if (!state.pc) return;
  try {
    if (signal.signal_type === "answer" && signal.payload?.sdp) {
      if (state.pc.signalingState === "have-local-offer") {
        await state.pc.setRemoteDescription(new RTCSessionDescription({ type: "answer", sdp: signal.payload.sdp }));
        await flushPendingCandidates();
        if ($("call-card")) $("call-card").classList.remove("ringing");
        clearTimeout(state.callRingTimer);
        if ($("call-subtitle")) $("call-subtitle").textContent = "Negotiating best network path…";
        scheduleWssFallback(5500);
      }
    } else if (signal.signal_type === "offer" && signal.payload?.sdp) {
      // Handle ICE restart / renegotiation offer from peer
      await state.pc.setRemoteDescription(new RTCSessionDescription({ type: "offer", sdp: signal.payload.sdp }));
      await flushPendingCandidates();
      const answer = await state.pc.createAnswer();
      await state.pc.setLocalDescription(answer);
      await sendSignal(signal.sender_id, "answer", { sdp: answer.sdp, type: answer.type });
    } else if (signal.signal_type === "ice-candidate" && signal.payload) {
      await addCandidateSafe(signal.payload);
    }
  } catch (err) {
    console.warn("WebRTC signal error:", err);
  }
}

async function acceptCall() {
  const incoming = state.incomingCall;
  if (!incoming || state.callBusy) return;
  state.callBusy = true;
  stopRingTone();
  clearTimeout(state.callRingTimer);
  try {
    state.callType = incoming.call.call_type;
    state.facingMode = "user";
    state.micMuted = false;
    state.camOff = false;
    state.pendingCandidates = [];
    state.seenCandidates = new Set();
    state.iceRestartAttempts = 0;

    if ($("call-card")) $("call-card").classList.remove("ringing");
    if ($("accept-call")) $("accept-call").hidden = true;
    if ($("end-call")) $("end-call").textContent = "End call";
    showCall("Connecting to " + profileName(incoming.peer), state.callType === "video" ? "VIDEO CALL" : "AUDIO CALL", incoming.peer);
    setConnBadge("Starting media…", "");

    const [stream, iceCfg] = await Promise.all([getLocalMedia(state.callType, state.facingMode), fetchIceConfig()]);
    attachLocalStream(stream);

    state.call = { id: incoming.call.id, peerId: incoming.signal.sender_id, peer: incoming.peer, initiator: false };
    state.incomingCall = null;
    joinWssRelayChannel(state.call.id);

    if (!incoming.signal.payload?.sdp) {
      throw new Error("Caller offer was missing. Please ask them to call again.");
    }

    setConnBadge(iceCfg.relayEnabled ? "Connecting (P2P + Relay)…" : "Connecting (P2P + WSS)…", iceCfg.relayEnabled ? "relay" : "");
    const pc = createPeerConnection(iceCfg.iceServers);
    await pc.setRemoteDescription(new RTCSessionDescription({ type: "offer", sdp: incoming.signal.payload.sdp }));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await sendSignal(state.call.peerId, "answer", { sdp: answer.sdp, type: answer.type });
    await supabase.from("call_sessions").update({ status: "accepted", accepted_at: new Date().toISOString() }).eq("id", state.call.id);

    // Fetch any ICE candidates sent by caller while ringing
    const { data: earlySignals } = await supabase.from("call_signals")
      .select("payload")
      .eq("call_id", state.call.id)
      .eq("recipient_id", state.user.id)
      .eq("signal_type", "ice-candidate")
      .order("created_at", { ascending: true });
    for (const row of earlySignals || []) {
      await addCandidateSafe(row.payload);
    }
    await flushPendingCandidates();

    if ($("call-title")) $("call-title").textContent = profileName(incoming.peer);
    if ($("call-subtitle")) $("call-subtitle").textContent = "Negotiating best network path…";
    scheduleWssFallback(5500);
  } catch (error) {
    if (state.call?.id) {
      await supabase.from("call_sessions").update({ status: "ended", ended_at: new Date().toISOString() }).eq("id", state.call.id);
    }
    cleanupCall();
    toast("Could not join call: " + (error.message || "Please try again."));
  } finally {
    state.callBusy = false;
  }
}

async function declineCall() {
  stopRingTone();
  clearTimeout(state.callRingTimer);
  if (state.incomingCall) {
    const { signal, call } = state.incomingCall;
    try {
      await supabase.from("call_signals").insert({ call_id: call.id, sender_id: state.user.id, recipient_id: signal.sender_id, signal_type: "decline" });
      await supabase.from("call_sessions").update({ status: "declined", ended_at: new Date().toISOString() }).eq("id", call.id);
    } catch {}
  }
  cleanupCall();
}

function toggleMute() {
  if (!state.localStream) return;
  state.micMuted = !state.micMuted;
  state.localStream.getAudioTracks().forEach((t) => { t.enabled = !state.micMuted; });
  updateCallButtons();
}

function toggleCamera() {
  if (!state.localStream || state.callType !== "video") return;
  state.camOff = !state.camOff;
  state.localStream.getVideoTracks().forEach((t) => { t.enabled = !state.camOff; });
  if (state.camOff && state.wssActive && state.wssChannel) {
    state.wssChannel.send({ type: "broadcast", event: "ctl", payload: { type: "cam-off" } }).catch(() => {});
  }
  updateCallButtons();
}

async function flipCamera() {
  if (!state.localStream || state.callType !== "video" || !state.pc) return;
  const nextFacing = state.facingMode === "user" ? "environment" : "user";
  try {
    const temp = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { exact: nextFacing }, width: { ideal: 1280 }, height: { ideal: 720 } }
    }).catch(() => navigator.mediaDevices.getUserMedia({ video: { facingMode: nextFacing } }));
    const newTrack = temp.getVideoTracks()[0];
    if (!newTrack) return;
    newTrack.enabled = !state.camOff;
    const sender = state.pc.getSenders().find((s) => s.track?.kind === "video");
    if (sender) await sender.replaceTrack(newTrack);
    state.localStream.getVideoTracks().forEach((old) => {
      state.localStream.removeTrack(old);
      old.stop();
    });
    state.localStream.addTrack(newTrack);
    state.facingMode = nextFacing;
    updateCallButtons();
  } catch {
    toast("No second camera found on this device.");
  }
}

function showCall(title, label, peer = null) {
  if ($("call-title")) $("call-title").textContent = title;
  if ($("call-label")) $("call-label").textContent = label;
  if ($("call-subtitle")) $("call-subtitle").textContent = "Setting up secure peer-to-peer connection…";
  if ($("rtc-call-stage")) {
    $("rtc-call-stage").dataset.mode = state.callType || "video";
    $("rtc-call-stage").dataset.remote = "waiting";
  }
  if (peer) setRemotePlaceholder(peer, state.callType === "video" ? "Connecting video…" : "Connecting audio…");
  if ($("call-modal")) $("call-modal").hidden = false;
  updateCallButtons();
}

async function endCall() {
  clearTimeout(state.iceRestartTimer);
  clearTimeout(state.callRingTimer);
  const current = state.call;
  cleanupCall();
  if (current) {
    try {
      await supabase.from("call_signals").insert({
        call_id: current.id, sender_id: state.user.id, recipient_id: current.peerId, signal_type: "hangup", payload: null
      });
      await supabase.from("call_sessions").update({ status: "ended", ended_at: new Date().toISOString() }).eq("id", current.id);
    } catch {}
  }
}

function cleanupCall(close = true) {
  stopRingTone();
  stopCallTimer();
  leaveWssRelayChannel();
  clearTimeout(state.callRingTimer);
  clearTimeout(state.iceRestartTimer);
  state.iceRestartAttempts = 0;
  try {
    if (state.pc) {
      state.pc.onicecandidate = null;
      state.pc.ontrack = null;
      state.pc.oniceconnectionstatechange = null;
      state.pc.onconnectionstatechange = null;
      state.pc.close();
    }
  } catch {}
  state.pc = null;
  if (state.localStream) {
    state.localStream.getTracks().forEach((t) => { try { t.stop(); } catch {} });
    state.localStream = null;
  }
  state.remoteStream = null;
  if ($("local-video")) $("local-video").srcObject = null;
  if ($("remote-video")) $("remote-video").srcObject = null;
  const rc = $("remote-canvas");
  if (rc) rc.getContext("2d")?.clearRect(0, 0, rc.width, rc.height);
  if ($("rtc-call-stage")) {
    $("rtc-call-stage").dataset.remote = "waiting";
    $("rtc-call-stage").dataset.transport = "webrtc";
  }
  state.pendingCandidates = [];
  state.seenCandidates = new Set();
  state.micMuted = false;
  state.camOff = false;
  state.facingMode = "user";
  state.call = null;
  state.incomingCall = null;
  state.callBusy = false;
  setConnBadge("", "");
  updateCallButtons();
  if ($("call-card")) $("call-card").classList.remove("ringing");
  if ($("accept-call")) $("accept-call").hidden = true;
  if ($("end-call")) $("end-call").textContent = "End call";
  if (close && $("call-modal")) $("call-modal").hidden = true;
}

/* Social Feed, Stories, Vault, Likes & Comments */
async function signedSocialUrl(path) {
  const { data, error } = await supabase.storage.from(SOCIAL_BUCKET).createSignedUrl(path, 3600);
  if (error) throw error;
  return data.signedUrl;
}
async function uploadSocialFile(file, folder) {
  if (!file || !mediaAllowed.includes(file.type)) throw new Error("Choose JPG, PNG, WEBP, GIF, MP4 or WEBM.");
  if (file.size > 50 * 1024 * 1024) throw new Error("Choose a file smaller than 50 MB.");
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const path = state.user.id + "/" + folder + "/" + crypto.randomUUID() + "-" + safeName;
  const { error } = await supabase.storage.from(SOCIAL_BUCKET).upload(path, file, { upsert: false, contentType: file.type });
  if (error) throw error;
  return path;
}
function subscribeSocialUpdates() {
  supabase.channel("zynk-social-feed-" + state.user.id)
    .on("postgres_changes", { event: "*", schema: "public", table: "posts" }, () => loadFeed())
    .on("postgres_changes", { event: "*", schema: "public", table: "post_likes" }, () => loadFeed())
    .on("postgres_changes", { event: "*", schema: "public", table: "comments" }, () => loadFeed())
    .on("postgres_changes", { event: "*", schema: "public", table: "stories" }, () => loadStories())
    .subscribe();
}

const SVG_HEART = '<svg viewBox="0 0 24 24"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>';
const SVG_COMMENT = '<svg viewBox="0 0 24 24"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>';
const SVG_SHARE = '<svg viewBox="0 0 24 24"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>';
const SVG_SAVE = '<svg viewBox="0 0 24 24"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>';

async function loadFeed() {
  const box = $("feed-list");
  if (!box || document.body.dataset.view === "chat") return;
  box.innerHTML = '<p class="empty">Loading posts…</p>';
  const { data: saves, error: saveError } = await supabase.from("post_saves").select("post_id").eq("user_id", state.user.id);
  if (saveError) { box.innerHTML = '<p class="empty">Could not load Vault: ' + escapeHtml(saveError.message) + "</p>"; return; }
  state.savedPostIds = (saves || []).map((x) => x.post_id);

  let query = supabase.from("posts")
    .select("id,user_id,caption,media_url,media_type,is_reel,created_at,profiles!posts_user_id_fkey(id,username,display_name,avatar_url)")
    .order("created_at", { ascending: false }).limit(40);
  if (state.feedMode === "saved") {
    if (!state.savedPostIds.length) {
      box.innerHTML = '<div class="feed-empty"><span>🔖</span><strong>Your Vault is empty</strong><small>Bookmark posts you love to save them here.</small></div>';
      return;
    }
    query = query.in("id", state.savedPostIds);
  } else {
    query = query.eq("is_reel", state.feedMode === "reels");
  }

  const { data: posts, error } = await query;
  if (error) { box.innerHTML = '<p class="empty">Could not load posts: ' + escapeHtml(error.message) + "</p>"; return; }
  if (!posts?.length) {
    box.innerHTML = `<div class="feed-empty"><span>📸</span><strong>${state.feedMode === "reels" ? "No reels yet" : "No posts yet"}</strong><small>Share your first photo or video above!</small></div>`;
    return;
  }

  const ids = posts.map((p) => p.id);
  const [likesRes, commentsRes] = await Promise.all([
    supabase.from("post_likes").select("post_id,user_id").in("post_id", ids),
    supabase.from("comments").select("post_id,user_id,content,created_at").in("post_id", ids).order("created_at", { ascending: false })
  ]);
  const likes = likesRes.data || [], comments = commentsRes.data || [];
  const userIds = [...new Set(comments.map((c) => c.user_id))];
  const people = {};
  if (userIds.length) {
    const { data } = await supabase.from("profiles").select("id,username,display_name").in("id", userIds);
    (data || []).forEach((p) => (people[p.id] = p));
  }

  box.innerHTML = "";
  for (const post of posts) {
    const card = document.createElement("article");
    card.className = "feed-post";
    const person = post.profiles || {};
    const postLikes = likes.filter((x) => x.post_id === post.id);
    const postComments = comments.filter((x) => x.post_id === post.id);
    const liked = postLikes.some((x) => x.user_id === state.user.id);
    const isSaved = state.savedPostIds.includes(post.id);
    const isOwn = post.user_id === state.user.id;

    let media = "";
    if (post.media_url) {
      try {
        const url = await signedSocialUrl(post.media_url);
        media = post.media_type === "video"
          ? `<video class="feed-media" src="${escapeHtml(url)}" controls playsinline preload="metadata"></video>`
          : `<img class="feed-media" src="${escapeHtml(url)}" alt="Post by ${escapeHtml(profileName(person))}">`;
      } catch {
        media = '<div class="empty">Media unavailable</div>';
      }
    }

    const commentPreview = postComments.slice(0, 3).reverse()
      .map((c) => `<p class="comment-line"><b>${escapeHtml(people[c.user_id]?.username || profileName(people[c.user_id]))}</b>${escapeHtml(c.content)}</p>`).join("");

    card.innerHTML = `
      <header class="feed-post-head">
        <a class="avatar-ring-sm" href="profile.html?id=${encodeURIComponent(person.id || post.user_id)}"><div class="avatar">${avatarMarkup(person)}</div></a>
        <div class="feed-author">
          <strong><a href="profile.html?id=${encodeURIComponent(person.id || post.user_id)}">${escapeHtml(person.username || profileName(person))}</a></strong>
          <small>${formatDate(post.created_at)}</small>
        </div>
        ${post.is_reel ? '<span class="reel-label">REEL</span>' : ""}
        ${isOwn ? `<button class="post-del-btn" data-delete-post="${post.id}" type="button" title="Delete post">Delete</button>` : ""}
      </header>
      ${media ? `<div class="feed-media-wrap" data-dbl-like="${post.id}">${media}</div>` : ""}
      <div class="feed-post-body">
        <div class="feed-actions">
          <button class="feed-action ${liked ? "liked" : ""}" data-like="${post.id}" type="button" aria-label="Like">${SVG_HEART}</button>
          <button class="feed-action" data-comment="${post.id}" type="button" aria-label="Comment">${SVG_COMMENT}</button>
          <button class="feed-action" data-share="${post.id}" type="button" aria-label="Share link">${SVG_SHARE}</button>
          <button class="feed-action vault-action ${isSaved ? "saved" : ""}" data-save="${post.id}" type="button" aria-label="Save to Vault">${SVG_SAVE}</button>
        </div>
        <div class="feed-likes-line">${postLikes.length} ${postLikes.length === 1 ? "like" : "likes"}</div>
        ${post.caption ? `<p class="feed-caption"><b>${escapeHtml(person.username || profileName(person))}</b>${escapeHtml(post.caption)}</p>` : ""}
        <div class="comment-preview">${commentPreview}</div>
        <form class="comment-form" data-comment-form="${post.id}">
          <input name="content" maxlength="500" placeholder="Add a comment…" required>
          <button type="submit">Post</button>
        </form>
      </div>`;
    box.appendChild(card);
  }
}

async function deletePost(postId) {
  if (!confirm("Delete this post?")) return;
  const { error } = await supabase.from("posts").delete().eq("id", postId).eq("user_id", state.user.id);
  if (error) { toast(error.message); return; }
  toast("Post deleted.");
  await Promise.all([loadFeed(), loadCreatorSnapshot()]);
}

async function toggleSavePost(postId) {
  const saved = state.savedPostIds.includes(postId);
  const res = saved
    ? await supabase.from("post_saves").delete().eq("user_id", state.user.id).eq("post_id", postId)
    : await supabase.from("post_saves").insert({ user_id: state.user.id, post_id: postId });
  if (res.error) { toast(res.error.message); return; }
  toast(saved ? "Removed from Vault." : "Saved to your Vault.");
  await loadFeed();
}

async function loadCreatorSnapshot() {
  if (!$("stat-posts")) return;
  const [posts, follows] = await Promise.all([
    supabase.from("posts").select("id", { count: "exact", head: true }).eq("user_id", state.user.id),
    supabase.from("follows").select("follower_id", { count: "exact", head: true }).eq("following_id", state.user.id)
  ]);
  $("stat-posts").textContent = posts.count ?? "0";
  $("stat-followers").textContent = follows.count ?? "0";
  const { data: ownPosts } = await supabase.from("posts").select("id").eq("user_id", state.user.id).limit(500);
  const ids = (ownPosts || []).map((p) => p.id);
  if (!ids.length) { $("stat-likes").textContent = "0"; return; }
  const likes = await supabase.from("post_likes").select("post_id", { count: "exact", head: true }).in("post_id", ids);
  $("stat-likes").textContent = likes.count ?? "0";
}

function renderDailyPulse() {
  if (!$("pulse-question")) return;
  const prompts = [
    "What is one small win you had today?",
    "What skill would you love to learn next?",
    "Share a place that makes you feel inspired.",
    "What is one idea you wish more people explored?",
    "What song, book or film changed your perspective?",
    "What are you curious about this week?",
    "Describe today in three words."
  ];
  $("pulse-question").textContent = prompts[Math.floor(Date.now() / 86400000) % prompts.length];
}

async function loadStories() {
  const box = $("story-list");
  if (!box || document.body.dataset.view === "chat") return;
  const { data, error } = await supabase.from("stories")
    .select("id,user_id,media_url,media_type,created_at,expires_at,profiles!stories_user_id_fkey(id,username,display_name,avatar_url)")
    .gt("expires_at", new Date().toISOString()).order("created_at", { ascending: true }).limit(60);
  if (error) { box.innerHTML = '<p class="empty">Could not load stories.</p>'; return; }
  state.stories = data || [];
  const own = state.stories.filter((s) => s.user_id === state.user.id);
  const others = state.stories.filter((s) => s.user_id !== state.user.id);

  box.innerHTML = `
    <button class="story-item own-story ${own.length ? "has-story" : ""}" id="own-story-btn" type="button">
      <span class="story-ring" style="position:relative">
        <span class="story-avatar">${avatarMarkup(state.profile)}</span>
        <span class="story-plus-badge">+</span>
      </span>
      <small>${own.length ? "Your story" : "Add story"}</small>
    </button>` +
    others.map((s) => `
      <button class="story-item" data-story="${s.id}" type="button">
        <span class="story-ring"><span class="story-avatar">${avatarMarkup(s.profiles)}</span></span>
        <small>${escapeHtml(s.profiles?.username || profileName(s.profiles))}</small>
      </button>`).join("");

  $("own-story-btn").addEventListener("click", () => {
    if (own.length) viewStory(own[own.length - 1].id);
    else $("story-file")?.click();
  });
  box.querySelectorAll("[data-story]").forEach((b) => b.addEventListener("click", () => viewStory(b.dataset.story)));
}

async function viewStory(id) {
  const story = state.stories.find((s) => s.id === id);
  if (!story) return;
  try {
    const url = await signedSocialUrl(story.media_url);
    $("story-viewer-content").innerHTML = story.media_type === "video"
      ? `<video src="${escapeHtml(url)}" controls autoplay playsinline></video>`
      : `<img src="${escapeHtml(url)}" alt="Story">`;
    $("story-viewer").hidden = false;
  } catch (error) {
    toast("Could not open story: " + error.message);
  }
}

async function publishPost(event) {
  event.preventDefault();
  const file = $("post-file")?.files?.[0];
  const caption = $("post-caption").value.trim();
  const isReel = $("post-is-reel")?.checked || false;
  if (!file && !caption) { toast("Add a caption or choose a photo/video."); return; }
  if (isReel && (!file || !file.type.startsWith("video/"))) { toast("A Reel needs a video file."); return; }
  $("publish-post").disabled = true;
  try {
    let media_url = null, media_type = null;
    if (file) { media_url = await uploadSocialFile(file, "posts"); media_type = mediaKind(file); }
    const { error } = await supabase.from("posts").insert({ user_id: state.user.id, caption: caption || null, media_url, media_type, visibility: "public", is_reel: isReel });
    if (error) throw error;
    $("post-form").reset();
    if ($("post-file-name")) $("post-file-name").textContent = "Add a photo or short video";
    toast(isReel ? "Your Reel is live!" : "Shared to your feed!");
    await Promise.all([loadFeed(), loadCreatorSnapshot()]);
  } catch (error) {
    toast(error.message || "Could not publish post.");
  } finally {
    $("publish-post").disabled = false;
  }
}

async function publishStory(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const media_url = await uploadSocialFile(file, "stories");
    const { error } = await supabase.from("stories").insert({
      user_id: state.user.id, media_url, media_type: mediaKind(file), visibility: "public",
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
    });
    if (error) throw error;
    toast("Your story is live for 24 hours!");
    await loadStories();
  } catch (error) {
    toast(error.message || "Could not publish story.");
  } finally {
    event.target.value = "";
  }
}

async function togglePostLike(postId, forceLike = false) {
  const { data: existing, error } = await supabase.from("post_likes").select("post_id").eq("post_id", postId).eq("user_id", state.user.id).maybeSingle();
  if (error) { toast(error.message); return; }
  if (forceLike && existing) return;
  const res = existing
    ? await supabase.from("post_likes").delete().eq("post_id", postId).eq("user_id", state.user.id)
    : await supabase.from("post_likes").insert({ post_id: postId, user_id: state.user.id });
  if (res.error) { toast(res.error.message); return; }
  await Promise.all([loadFeed(), loadCreatorSnapshot()]);
}

async function submitComment(event) {
  const form = event.target.closest("[data-comment-form]");
  if (!form) return;
  event.preventDefault();
  const postId = form.dataset.commentForm;
  const content = new FormData(form).get("content")?.toString().trim();
  if (!content) return;
  const { error } = await supabase.from("comments").insert({ post_id: postId, user_id: state.user.id, content });
  if (error) { toast(error.message); return; }
  form.reset();
  await loadFeed();
}

/* Wire Events Safely */
$("message-form")?.addEventListener("submit", sendMessage);
$("user-search")?.addEventListener("input", (e) => {
  clearTimeout(userSearchTimer);
  const val = e.target.value;
  userSearchTimer = setTimeout(() => searchUsers(val), 240);
});
$("user-search")?.addEventListener("keydown", (e) => { if (e.key === "Escape") { $("user-search").value = ""; searchUsers(""); } });
document.addEventListener("click", (e) => {
  if (!e.target.closest(".header-actions") && !e.target.closest("#search-results") && $("search-results")) $("search-results").hidden = true;
});
document.querySelectorAll(".emoji-btn").forEach((b) => b.addEventListener("click", () => {
  const inp = $("message-input");
  if (!inp || inp.disabled) return;
  inp.value += b.textContent;
  inp.focus();
}));

$("post-form")?.addEventListener("submit", publishPost);
$("post-file")?.addEventListener("change", (e) => { if ($("post-file-name")) $("post-file-name").textContent = e.target.files?.[0]?.name || "Add a photo or short video"; });
$("story-file")?.addEventListener("change", publishStory);
$("close-story")?.addEventListener("click", () => { $("story-viewer").hidden = true; $("story-viewer-content").innerHTML = ""; });
$("story-viewer")?.addEventListener("click", (e) => { if (e.target.id === "story-viewer") { $("story-viewer").hidden = true; $("story-viewer-content").innerHTML = ""; } });

$("feed-list")?.addEventListener("click", (e) => {
  const like = e.target.closest("[data-like]"); if (like) togglePostLike(like.dataset.like);
  const save = e.target.closest("[data-save]"); if (save) toggleSavePost(save.dataset.save);
  const del = e.target.closest("[data-delete-post]"); if (del) deletePost(del.dataset.deletePost);
  const share = e.target.closest("[data-share]");
  if (share) {
    navigator.clipboard?.writeText(location.origin + "/pages/home.html#feed").then(() => toast("Link copied!")).catch(() => toast("Share link ready."));
  }
  const comment = e.target.closest("[data-comment]");
  if (comment) comment.closest(".feed-post")?.querySelector("input[name=content]")?.focus();
});
$("feed-list")?.addEventListener("dblclick", (e) => {
  const wrap = e.target.closest("[data-dbl-like]");
  if (!wrap) return;
  const burst = document.createElement("span");
  burst.className = "heart-burst";
  burst.textContent = "❤";
  wrap.appendChild(burst);
  setTimeout(() => burst.remove(), 750);
  togglePostLike(wrap.dataset.dblLike, true);
});
$("feed-list")?.addEventListener("submit", submitComment);

function setFeedTab(mode) {
  state.feedMode = mode;
  document.querySelectorAll("[data-feed]").forEach((x) => x.classList.toggle("active", x.dataset.feed === mode));
  loadFeed();
  $("feed")?.scrollIntoView({ behavior: "smooth" });
}
document.querySelectorAll("[data-feed]").forEach((b) => b.addEventListener("click", () => setFeedTab(b.dataset.feed)));
document.querySelectorAll("[data-nav-feed]").forEach((b) => b.addEventListener("click", () => setFeedTab(b.dataset.navFeed)));

$("new-chat")?.addEventListener("click", () => { $("user-search")?.focus(); toast("Search a username above to start a chat."); });
$("pulse-create")?.addEventListener("click", () => {
  $("post-caption").value = $("pulse-question").textContent + "\n";
  $("post-caption").focus();
  $("post-form").scrollIntoView({ behavior: "smooth", block: "center" });
});
$("attachment")?.addEventListener("change", (e) => { if ($("attachment-name")) $("attachment-name").textContent = e.target.files?.[0]?.name || ""; });
$("logout")?.addEventListener("click", async () => { await supabase.auth.signOut(); location.href = "./login.html"; });
$("audio-call")?.addEventListener("click", () => startCall("audio"));
$("video-call")?.addEventListener("click", () => startCall("video"));
$("mute-call")?.addEventListener("click", toggleMute);
$("camera-call")?.addEventListener("click", toggleCamera);
$("flip-call")?.addEventListener("click", flipCamera);
$("fit-call")?.addEventListener("click", toggleVideoFit);
$("rtc-call-stage")?.addEventListener("click", () => {
  $("remote-video")?.play().catch(() => {});
  $("local-video")?.play().catch(() => {});
  ensureWssAudioCtx();
});
$("accept-call")?.addEventListener("click", acceptCall);
$("end-call")?.addEventListener("click", () => (state.incomingCall ? declineCall() : endCall()));
window.addEventListener("beforeunload", () => {
  if (state.call) {
    try { sendSignal(state.call.peerId, "hangup"); } catch {}
    cleanupCall(false);
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!$("story-viewer")?.hidden) { $("story-viewer").hidden = true; $("story-viewer-content").innerHTML = ""; }
    if (!$("group-modal")?.hidden) closeGroupModal();
  }
});

init().catch((error) => toast(error.message || "ZYNK could not start."));
