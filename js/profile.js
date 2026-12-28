import { supabase } from "./supabase.js";

const $ = (id) => document.getElementById(id);
let viewer, profile, activeTab = "posts", selectedAvatarFile = null, removeAvatar = false, isFollowing = false;

const escapeHtml = (v = "") => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const initials = (v = "Z") => (v || "Z").trim().slice(0, 1).toUpperCase() || "Z";
const setStatus = (msg) => { if ($("profile-status")) $("profile-status").textContent = msg; };

function applyTheme(dark) {
  document.body.classList.toggle("theme-dark", dark);
  const label = $("theme-toggle")?.querySelector("b");
  if (label) label.textContent = dark ? "Light mode" : "Dark mode";
  try { localStorage.setItem("zynk-theme", dark ? "dark" : "light"); } catch {}
}
applyTheme(localStorage.getItem("zynk-theme") === "dark");
$("theme-toggle")?.addEventListener("click", () => applyTheme(!document.body.classList.contains("theme-dark")));
$("theme-toggle-m")?.addEventListener("click", () => applyTheme(!document.body.classList.contains("theme-dark")));

async function profilePhotoUrl(path) {
  if (!path) return null;
  if (/^https?:\/\//i.test(path)) return path;
  const { data, error } = await supabase.storage.from("zynk-social-media").createSignedUrl(path, 3600);
  return error ? null : data?.signedUrl;
}
function paintAvatar(target, url, fallback) {
  if (!target) return;
  target.innerHTML = url ? `<img src="${escapeHtml(url)}" alt="Profile photo">` : escapeHtml(initials(fallback || "Z"));
}
async function signedPostUrl(path) {
  if (!path) return null;
  if (/^https?:\/\//i.test(path)) return path;
  const { data, error } = await supabase.storage.from("zynk-social-media").createSignedUrl(path, 3600);
  return error ? null : data?.signedUrl;
}

async function loadCounts(id) {
  const [posts, followers, following] = await Promise.all([
    supabase.from("posts").select("id", { count: "exact", head: true }).eq("user_id", id),
    supabase.from("follows").select("follower_id", { count: "exact", head: true }).eq("following_id", id),
    supabase.from("follows").select("following_id", { count: "exact", head: true }).eq("follower_id", id)
  ]);
  $("profile-post-count").textContent = posts.count ?? 0;
  $("profile-follower-count").textContent = followers.count ?? 0;
  $("profile-following-count").textContent = following.count ?? 0;
}

async function updateFollowButton() {
  const btn = $("follow-toggle");
  if (!btn || viewer.id === profile.id) return;
  const { data } = await supabase.from("follows").select("follower_id").eq("follower_id", viewer.id).eq("following_id", profile.id).maybeSingle();
  isFollowing = !!data;
  btn.textContent = isFollowing ? "Following" : "Follow";
  btn.classList.toggle("primary", !isFollowing);
  btn.hidden = false;
}

async function loadProfile() {
  const targetId = new URLSearchParams(location.search).get("id");
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) { location.replace("login.html"); return; }
  viewer = session.user;
  const id = targetId || viewer.id;
  const { data, error } = await supabase.from("profiles").select("id,username,display_name,bio,avatar_url").eq("id", id).maybeSingle();
  if (error || !data) {
    $("profile-username").textContent = "Profile unavailable";
    $("profile-post-grid").innerHTML = '<p class="profile-empty">This profile could not be found.</p>';
    return;
  }
  profile = data;
  document.title = (profile.username ? "@" + profile.username : "Profile") + " · ZYNK";
  $("profile-username").textContent = profile.username ? "@" + profile.username : "ZYNK member";
  $("profile-display-name").textContent = profile.display_name || "";
  $("profile-bio-text").textContent = profile.bio || "";
  paintAvatar($("profile-photo"), await profilePhotoUrl(profile.avatar_url), profile.display_name || profile.username || "Z");

  const own = viewer.id === profile.id;
  $("edit-profile-toggle").hidden = !own;
  $("profile-logout").hidden = !own;
  if ($("saved-tab")) $("saved-tab").hidden = !own;
  if ($("message-profile")) $("message-profile").hidden = own;

  if (!own) await updateFollowButton();
  await loadCounts(id);
  await loadPosts();
}

async function loadPosts() {
  const box = $("profile-post-grid");
  let data = [], error = null;

  if (activeTab === "saved" && viewer.id === profile.id) {
    const { data: saves, error: sErr } = await supabase.from("post_saves").select("post_id").eq("user_id", viewer.id);
    if (sErr) { box.innerHTML = `<p class="profile-empty">${escapeHtml(sErr.message)}</p>`; return; }
    const ids = (saves || []).map((s) => s.post_id);
    if (!ids.length) { box.innerHTML = '<p class="profile-empty">No saved posts in your Vault yet.</p>'; return; }
    const res = await supabase.from("posts").select("id,caption,media_url,media_type,is_reel,created_at").in("id", ids).order("created_at", { ascending: false }).limit(60);
    data = res.data || []; error = res.error;
  } else {
    const res = await supabase.from("posts")
      .select("id,caption,media_url,media_type,is_reel,created_at")
      .eq("user_id", profile.id)
      .eq("is_reel", activeTab === "reels")
      .order("created_at", { ascending: false }).limit(60);
    data = res.data || []; error = res.error;
  }

  if (error) { box.innerHTML = `<p class="profile-empty">Could not load posts. ${escapeHtml(error.message)}</p>`; return; }
  if (!data.length) {
    box.innerHTML = `<p class="profile-empty">${activeTab === "reels" ? "No reels shared yet." : "No posts yet. Share your first moment from Home."}</p>`;
    return;
  }
  const cards = await Promise.all(data.map(async (post) => {
    const url = await signedPostUrl(post.media_url);
    const media = url
      ? (post.media_type === "video"
          ? `<video src="${escapeHtml(url)}" muted playsinline></video>`
          : `<img src="${escapeHtml(url)}" alt="${escapeHtml(post.caption || "Post")}">`)
      : `<span class="profile-empty" style="padding:12px;font-size:12px">${escapeHtml((post.caption || "ZYNK post").slice(0, 60))}</span>`;
    return `<article class="profile-post" title="${escapeHtml(post.caption || "ZYNK post")}">${media}${post.is_reel ? '<span class="reel-mark">▶</span>' : ""}</article>`;
  }));
  box.innerHTML = cards.join("");
}

$("follow-toggle")?.addEventListener("click", async () => {
  const btn = $("follow-toggle");
  btn.disabled = true;
  if (isFollowing) {
    await supabase.from("follows").delete().eq("follower_id", viewer.id).eq("following_id", profile.id);
  } else {
    await supabase.from("follows").insert({ follower_id: viewer.id, following_id: profile.id, status: "accepted" });
  }
  btn.disabled = false;
  await updateFollowButton();
  await loadCounts(profile.id);
});

$("message-profile")?.addEventListener("click", () => {
  location.href = "chat.html?user=" + encodeURIComponent(profile.id);
});

$("edit-profile-toggle")?.addEventListener("click", async () => {
  $("edit-display-name").value = profile.display_name || "";
  $("edit-username").value = profile.username || "";
  $("edit-bio").value = profile.bio || "";
  selectedAvatarFile = null;
  removeAvatar = false;
  $("edit-avatar-file").value = "";
  $("remove-avatar").textContent = "Remove photo";
  paintAvatar($("avatar-preview"), await profilePhotoUrl(profile.avatar_url), profile.display_name || profile.username || "Z");
  $("profile-edit-form").hidden = false;
  $("profile-edit-form").scrollIntoView({ behavior: "smooth", block: "center" });
});

$("cancel-profile-edit")?.addEventListener("click", () => { $("profile-edit-form").hidden = true; setStatus(""); });

$("profile-edit-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const username = $("edit-username").value.trim().replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9_]{3,20}$/.test(username)) {
    setStatus("Username must be 3–20 characters using only letters, numbers or underscores.");
    return;
  }
  let avatarPath = removeAvatar ? null : profile.avatar_url;
  setStatus("Saving your profile…");
  if (selectedAvatarFile) {
    const ext = selectedAvatarFile.name.split(".").pop().toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
    const path = viewer.id + "/avatars/" + crypto.randomUUID() + "." + ext;
    const { data: uploaded, error: uploadError } = await supabase.storage.from("zynk-avatars").upload(path, selectedAvatarFile, { contentType: selectedAvatarFile.type, cacheControl: "3600", upsert: false });
    if (uploadError) { setStatus("Photo upload failed: " + uploadError.message); return; }
    avatarPath = supabase.storage.from("zynk-avatars").getPublicUrl(uploaded.path).data.publicUrl;
  }
  const updates = { display_name: $("edit-display-name").value.trim(), username, bio: $("edit-bio").value.trim(), avatar_url: avatarPath };
  const { data, error } = await supabase.from("profiles").update(updates).eq("id", viewer.id).select("id,username,display_name,bio,avatar_url").single();
  if (error) { setStatus(error.code === "23505" ? "That username is already taken." : error.message); return; }
  const previousAvatar = profile.avatar_url;
  profile = data;
  if (previousAvatar && previousAvatar !== avatarPath && !/^https?:\/\//i.test(previousAvatar)) {
    await supabase.storage.from("zynk-social-media").remove([previousAvatar]);
  }
  $("profile-edit-form").hidden = true;
  $("profile-username").textContent = "@" + (profile.username || "member");
  $("profile-display-name").textContent = profile.display_name || "";
  $("profile-bio-text").textContent = profile.bio || "";
  paintAvatar($("profile-photo"), await profilePhotoUrl(profile.avatar_url), profile.display_name || profile.username || "Z");
  selectedAvatarFile = null;
  removeAvatar = false;
  setStatus("Profile updated.");
});

$("edit-avatar-file")?.addEventListener("change", (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type)) { setStatus("Choose a JPG, PNG, WEBP or GIF image."); event.target.value = ""; return; }
  if (file.size > 5 * 1024 * 1024) { setStatus("Choose an image smaller than 5 MB."); event.target.value = ""; return; }
  selectedAvatarFile = file;
  removeAvatar = false;
  paintAvatar($("avatar-preview"), URL.createObjectURL(file), profile.display_name || profile.username || "Z");
  $("remove-avatar").textContent = "Cancel photo change";
  setStatus("Photo ready. Save changes to upload.");
});

$("remove-avatar")?.addEventListener("click", async () => {
  if (selectedAvatarFile) {
    selectedAvatarFile = null;
    $("edit-avatar-file").value = "";
    removeAvatar = false;
    $("remove-avatar").textContent = "Remove photo";
    paintAvatar($("avatar-preview"), await profilePhotoUrl(profile.avatar_url), profile.display_name || profile.username || "Z");
    setStatus("Photo change cancelled.");
    return;
  }
  removeAvatar = true;
  $("remove-avatar").textContent = "Keep current photo";
  paintAvatar($("avatar-preview"), null, profile.display_name || profile.username || "Z");
  setStatus("Photo will be removed when you save.");
});

document.querySelectorAll("[data-profile-tab]").forEach((button) => button.addEventListener("click", () => {
  activeTab = button.dataset.profileTab;
  document.querySelectorAll("[data-profile-tab]").forEach((x) => x.classList.toggle("active", x === button));
  loadPosts();
}));

$("profile-logout")?.addEventListener("click", async () => { await supabase.auth.signOut(); location.replace("login.html"); });
loadProfile();
