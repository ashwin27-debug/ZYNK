import { supabase } from "./supabase.js";
const $ = (id) => document.getElementById(id);
let viewer, profile, activeTab="posts";
const escapeHtml = (v="") => String(v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const initials = (v="Z") => v.trim().slice(0,1).toUpperCase() || "Z";
function setStatus(message){$("profile-status").textContent=message;}
async function signedPostUrl(path){
  if(!path)return null;
  if(/^https?:\/\//i.test(path))return path;
  const {data,error}=await supabase.storage.from("zynk-social-media").createSignedUrl(path,3600);
  return error?null:data?.signedUrl;
}
async function loadCounts(id){
  const [posts,followers,following]=await Promise.all([
    supabase.from("posts").select("id",{count:"exact",head:true}).eq("user_id",id),
    supabase.from("follows").select("follower_id",{count:"exact",head:true}).eq("following_id",id),
    supabase.from("follows").select("following_id",{count:"exact",head:true}).eq("follower_id",id)
  ]);
  $("profile-post-count").textContent=posts.count??0;
  $("profile-follower-count").textContent=followers.count??0;
  $("profile-following-count").textContent=following.count??0;
}
async function loadProfile(){
  const params=new URLSearchParams(location.search);
  const targetId=params.get("id");
  const {data:{session}}=await supabase.auth.getSession();
  if(!session){location.replace("login.html");return;}
  viewer=session.user;
  const id=targetId||viewer.id;
  const {data,error}=await supabase.from("profiles").select("id,username,display_name,bio,avatar_url").eq("id",id).maybeSingle();
  if(error||!data){$("profile-username").textContent="Profile unavailable";$("profile-post-grid").innerHTML='<p class="profile-empty">This profile could not be found.</p>';return;}
  profile=data;
  document.title=(profile.username?"@"+profile.username:"Profile")+" · ZYNK";
  $("profile-username").textContent=profile.username?"@"+profile.username:"ZYNK member";
  $("profile-display-name").textContent=profile.display_name||"";
  $("profile-bio-text").textContent=profile.bio||"";
  const photo=$("profile-photo");
  if(profile.avatar_url){photo.innerHTML='<img src="'+escapeHtml(profile.avatar_url)+'" alt="Profile photo">';}
  else photo.textContent=initials(profile.display_name||profile.username||"Z");
  const own=viewer.id===profile.id;
  $("edit-profile-toggle").hidden=!own;
  $("profile-logout").hidden=!own;
  await loadCounts(id);
  await loadPosts();
}
async function loadPosts(){
  const box=$("profile-post-grid");
  const {data,error}=await supabase.from("posts").select("id,caption,media_url,media_type,is_reel,created_at").eq("user_id",profile.id).eq("is_reel",activeTab==="reels").order("created_at",{ascending:false}).limit(60);
  if(error){box.innerHTML='<p class="profile-empty">Could not load posts. '+escapeHtml(error.message)+'</p>';return;}
  if(!data?.length){box.innerHTML='<p class="profile-empty">'+(activeTab==="reels"?"No reels shared yet.":"No posts yet. Share your first moment from Home.")+'</p>';return;}
  const cards=await Promise.all(data.map(async post=>{
    const url=await signedPostUrl(post.media_url);
    const media=url?(post.media_type==="video"?'<video src="'+escapeHtml(url)+'" muted playsinline></video>':'<img src="'+escapeHtml(url)+'" alt="'+escapeHtml(post.caption||"Post")+'">'):'<span class="profile-empty">Media unavailable</span>';
    return '<article class="profile-post" title="'+escapeHtml(post.caption||"ZYNK post")+'">'+media+(post.is_reel?'<span class="reel-mark">▶</span>':"")+'</article>';
  }));
  box.innerHTML=cards.join("");
}
$("edit-profile-toggle").addEventListener("click",()=>{
  $("edit-display-name").value=profile.display_name||"";
  $("edit-username").value=profile.username||"";
  $("edit-bio").value=profile.bio||"";
  $("edit-avatar-url").value=profile.avatar_url||"";
  $("profile-edit-form").hidden=false;
  $("profile-edit-form").scrollIntoView({behavior:"smooth",block:"center"});
});
$("cancel-profile-edit").addEventListener("click",()=>{$("profile-edit-form").hidden=true;setStatus("");});
$("profile-edit-form").addEventListener("submit",async event=>{
  event.preventDefault();
  const username=$("edit-username").value.trim().replace(/^@/,"").toLowerCase();
  if(!/^[a-z0-9._]{3,30}$/.test(username)){setStatus("Username must be 3–30 characters: letters, numbers, dots or underscores.");return;}
  const updates={display_name:$("edit-display-name").value.trim(),username,bio:$("edit-bio").value.trim(),avatar_url:$("edit-avatar-url").value.trim()||null};
  setStatus("Saving your profile…");
  const {data,error}=await supabase.from("profiles").update(updates).eq("id",viewer.id).select("id,username,display_name,bio,avatar_url").single();
  if(error){setStatus(error.code==="23505"?"That username is already taken. Choose another.":error.message);return;}
  profile=data;
  $("profile-edit-form").hidden=true;
  $("profile-username").textContent="@"+(profile.username||"member");
  $("profile-display-name").textContent=profile.display_name||"";
  $("profile-bio-text").textContent=profile.bio||"";
  const photo=$("profile-photo");
  photo.innerHTML=profile.avatar_url?'<img src="'+escapeHtml(profile.avatar_url)+'" alt="Profile photo">':escapeHtml(initials(profile.display_name||profile.username||"Z"));
  setStatus("Profile updated.");
});
document.querySelectorAll("[data-profile-tab]").forEach(button=>button.addEventListener("click",()=>{
  activeTab=button.dataset.profileTab;
  document.querySelectorAll("[data-profile-tab]").forEach(x=>x.classList.toggle("active",x===button));
  loadPosts();
}));
$("profile-logout").addEventListener("click",async()=>{await supabase.auth.signOut();location.replace("login.html");});
loadProfile();
