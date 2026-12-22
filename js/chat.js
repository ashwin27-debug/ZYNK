import { supabase } from "./supabase.js";

const $ = (id) => document.getElementById(id);
const state = { user:null, profile:null, conversations:[], activeId:null, activeChannel:null, callChannel:null, peer:null, call:null, localStream:null, remoteStream:null, queuedCandidates:[], callType:null, incomingCall:null, muted:false, cameraOff:false, feedMode:"posts", stories:[], savedPostIds:[] };
let userSearchTimer;
const toast = (message) => { const el=$("toast"); el.textContent=message; el.classList.add("show"); setTimeout(()=>el.classList.remove("show"),3200); };
const initials = (name="Z") => name.trim().slice(0,1).toUpperCase() || "Z";
const escapeHtml = (value="") => String(value).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const profileName = (p) => p?.display_name || p?.username || "ZYNK member";
const avatarMarkup = (p) => p?.avatar_url ? '<img src="'+escapeHtml(p.avatar_url)+'" alt="">' : escapeHtml(initials(profileName(p)));
const formatTime = (value) => new Date(value).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"});
const isGroup = (c) => c.is_group;
function setCallButtons(enabled){$("audio-call").disabled=!enabled;$("video-call").disabled=!enabled;}
function conversationLabel(c){
  if(c.is_group) return c.title || "Group conversation";
  const other=(c.conversation_members||[]).find(m=>m.user_id!==state.user.id)?.profiles;
  return profileName(other);
}
function conversationPeer(c){return (c.conversation_members||[]).find(m=>m.user_id!==state.user.id)?.profiles||null;}

async function init(){
  const {data:{session},error}=await supabase.auth.getSession();
  if(error||!session){location.replace("./login.html");return;}
  state.user=session.user;
  const {data:profile}=await supabase.from("profiles").select("*").eq("id",state.user.id).maybeSingle();
  state.profile=profile;
  $("my-identity").textContent=profile?.username ? "@"+profile.username : state.user.email;
  $("composer-avatar").innerHTML=avatarMarkup(profile);
  await Promise.all([loadConversations(),loadFeed(),loadStories(),loadCreatorSnapshot()]);
  const requestedUser=new URLSearchParams(location.search).get("user");
  if(requestedUser) await startConversation([requestedUser],null);
  renderDailyPulse();
  subscribeIncomingCalls();
  subscribeSocialUpdates();
}
async function loadConversations(){
  const {data,error}=await supabase.from("conversation_members")
    .select("conversation_id,role,conversations(id,title,is_group,created_at,conversation_members(user_id,profiles(id,username,display_name,avatar_url)))")
    .eq("user_id",state.user.id);
  if(error){toast("Could not load chats: "+error.message);return;}
  state.conversations=(data||[]).map(x=>x.conversations).filter(Boolean);
  renderConversations();
}
function renderConversations(){
  const list=$("conversation-list");
  if(!state.conversations.length){list.innerHTML='<p class="empty">No chats yet. Start one above.</p>';return;}
  list.innerHTML=state.conversations.map(c=>{
    const peer=conversationPeer(c); const label=conversationLabel(c);
    return '<button class="conversation '+(state.activeId===c.id?'active':'')+'" data-id="'+c.id+'"><div class="avatar">'+(c.is_group?'👥':avatarMarkup(peer))+'</div><div class="conversation-copy"><strong>'+escapeHtml(label)+'</strong><small>'+(c.is_group?'Group chat':'@'+escapeHtml(peer?.username||'member'))+'</small></div></button>';
  }).join("");
  list.querySelectorAll("[data-id]").forEach(b=>b.addEventListener("click",()=>openConversation(b.dataset.id)));
}
async function openConversation(id){
  state.activeId=id; const c=state.conversations.find(x=>x.id===id); if(!c)return;
  const peer=conversationPeer(c);
  $("peer-name").textContent=conversationLabel(c);
  $("peer-status").textContent=c.is_group?"Group conversation":peer?.username?"@"+peer.username:"Direct message";
  $("peer-avatar").innerHTML=c.is_group?"👥":avatarMarkup(peer);
  $("message-input").disabled=false;$("send-button").disabled=false;
  setCallButtons(!c.is_group && !!peer);
  renderConversations();
  $("messages").innerHTML='<p class="empty">Loading messages…</p>';
  if(state.activeChannel){await supabase.removeChannel(state.activeChannel);state.activeChannel=null;}
  const {data,error}=await supabase.from("messages").select("id,conversation_id,sender_id,body,media_url,media_type,created_at,edited_at,deleted_at,sender:profiles!messages_sender_id_fkey(id,username,display_name,avatar_url)")
    .eq("conversation_id",id).order("created_at",{ascending:true}).limit(100);
  if(error){toast("Could not load messages: "+error.message);return;}
  renderMessages(data||[]);
  state.activeChannel=supabase.channel("chat-messages-"+id)
    .on("postgres_changes",{event:"INSERT",schema:"public",table:"messages",filter:"conversation_id=eq."+id},payload=>{
      if(payload.new.sender_id!==state.user.id) appendMessage(payload.new);
    }).subscribe();
  await supabase.from("conversation_members").update({last_read_at:new Date().toISOString()}).eq("conversation_id",id).eq("user_id",state.user.id);
}
function renderMessages(messages){
  const box=$("messages");box.innerHTML="";
  if(!messages.length){box.innerHTML='<div class="welcome"><div class="welcome-mark">✦</div><h1>Say hello.</h1><p>Your conversation starts here.</p></div>';return;}
  messages.forEach(m=>appendMessage(m,false));box.scrollTop=box.scrollHeight;
}
async function mediaUrl(path){
  const {data,error}=await supabase.storage.from("zynk-chat-media").createSignedUrl(path,3600);
  return error?null:data?.signedUrl;
}
async function appendMessage(m,scroll=true){
  const box=$("messages");const empty=box.querySelector(".welcome");if(empty)empty.remove();
  if(box.querySelector('[data-message="'+m.id+'"]'))return;
  const mine=m.sender_id===state.user.id;
  const row=document.createElement("div");row.className="message-row "+(mine?"mine":"");row.dataset.message=m.id;
  const bubble=document.createElement("div");bubble.className="message-bubble";
  if(m.deleted_at){bubble.textContent="Message deleted";}
  else{
    if(m.body){const text=document.createElement("div");text.textContent=m.body;bubble.appendChild(text);}
    if(m.media_url){
      const url=await mediaUrl(m.media_url);
      if(url){
        let media;
        if(m.media_type==="image"){media=document.createElement("img");media.src=url;media.alt="Shared image";}
        else if(m.media_type==="video"){media=document.createElement("video");media.src=url;media.controls=true;media.playsInline=true;}
        else{media=document.createElement("a");media.href=url;media.target="_blank";media.rel="noopener";media.textContent="Open attachment";}
        media.className="message-media";bubble.appendChild(media);
      }else{const err=document.createElement("small");err.textContent="Attachment unavailable";bubble.appendChild(err);}
    }
  }
  const meta=document.createElement("div");meta.className="message-meta";meta.textContent=(mine?"You":profileName(m.sender))+" · "+formatTime(m.created_at);bubble.appendChild(meta);
  row.appendChild(bubble);box.appendChild(row);if(scroll)box.scrollTop=box.scrollHeight;
  if(!mine){
    await supabase.from("message_receipts").upsert({message_id:m.id,user_id:state.user.id,delivered_at:new Date().toISOString(),read_at:new Date().toISOString()},{onConflict:"message_id,user_id"});
  }
}
async function sendMessage(event){
  event.preventDefault();if(!state.activeId)return;
  const input=$("message-input"),file=$("attachment").files[0],body=input.value.trim();
  if(!body&&!file)return;
  $("send-button").disabled=true;
  let media_url=null,media_type=null;
  try{
    if(file){
      const allowed=["image/jpeg","image/png","image/webp","image/gif","video/mp4","video/webm","application/pdf"];
      if(!allowed.includes(file.type))throw new Error("This file type is not supported.");
      if(file.size>20*1024*1024)throw new Error("Please choose a file smaller than 20 MB.");
      const safeName=file.name.replace(/[^a-zA-Z0-9._-]/g,"_");
      const path=state.activeId+"/"+crypto.randomUUID()+"-"+safeName;
      const {error}=await supabase.storage.from("zynk-chat-media").upload(path,file,{upsert:false,contentType:file.type});
      if(error)throw error;
      media_url=path;media_type=file.type.startsWith("image/")?"image":file.type.startsWith("video/")?"video":"file";
    }
    const {data,error}=await supabase.from("messages").insert({conversation_id:state.activeId,sender_id:state.user.id,body:body||null,media_url,media_type}).select("id,conversation_id,sender_id,body,media_url,media_type,created_at").single();
    if(error)throw error;
    input.value="";$("attachment").value="";$("attachment-name").textContent="";
    await appendMessage(data);
  }catch(error){toast(error.message||"Message could not be sent.");}
  finally{$("send-button").disabled=false;input.focus();}
}
async function searchUsers(query){
  const box=$("search-results")||$("user-results");
  if(!box)return;
  const term=String(query||"").trim().replace(/^@/,"").replace(/[\\u0000-\\u001f]/g,"").slice(0,40);
  box.hidden=term.length===0;
  if(term.length<2){
    box.innerHTML='<p class="search-empty">Type at least 2 characters to find people.</p>';
    return;
  }
  box.innerHTML='<p class="search-empty">Searching ZYNK accounts…</p>';
  try{
    const pattern="%"+term+"%";
    const columns="id,username,display_name,avatar_url";
    const [byUsername,byName]=await Promise.all([
      supabase.from("profiles").select(columns).neq("id",state.user.id).ilike("username",pattern).limit(15),
      supabase.from("profiles").select(columns).neq("id",state.user.id).ilike("display_name",pattern).limit(15)
    ]);
    if(byUsername.error)throw byUsername.error;
    if(byName.error)throw byName.error;
    const unique=new Map();
    [...(byUsername.data||[]),...(byName.data||[])].forEach(profile=>unique.set(profile.id,profile));
    const results=[...unique.values()].sort((a,b)=>(a.username||"").localeCompare(b.username||"")).slice(0,15);
    if(!results.length){
      box.innerHTML='<p class="search-empty">No accounts found. Try their exact username or display name.</p>';
      return;
    }
    box.innerHTML=results.map(p=>'<article class="user-result-card"><div class="user-result-person"><div class="avatar">'+avatarMarkup(p)+'</div><div class="user-result-copy"><strong>'+escapeHtml(profileName(p))+'</strong><small>@'+escapeHtml(p.username||"username-not-set")+'</small></div></div><div class="search-result-actions"><a class="user-profile-btn" href="profile.html?id='+encodeURIComponent(p.id)+'">View profile</a><button class="user-message-btn" type="button" data-user="'+escapeHtml(p.id)+'">Message</button></div></article>').join("");
    box.querySelectorAll("[data-user]").forEach(button=>button.addEventListener("click",()=>startConversation([button.dataset.user],null)));
  }catch(error){
    box.innerHTML='<p class="search-empty">We could not search accounts. Please try again.</p>';
    toast("Search error: "+(error.message||"Please try again."));
  }
}
async function startConversation(memberIds,title){
  if(document.body.dataset.view==="home" && memberIds.length===1){location.href="chat.html?user="+encodeURIComponent(memberIds[0]);return;}
  const ids=[...new Set([state.user.id,...memberIds.filter(id=>id!==state.user.id)])];
  const {data,error}=await supabase.rpc("create_conversation",{p_member_ids:ids,p_title:title||null});
  if(error){toast("Could not create chat: "+error.message);return;}
  $("user-results").innerHTML="";$("user-search").value="";
  await loadConversations();await openConversation(data);
}
async function newGroup(){
  const usernames=prompt("Enter usernames separated by commas (without @):");
  if(!usernames)return;
  const names=usernames.split(",").map(x=>x.trim().replace(/^@/,"").toLowerCase()).filter(Boolean);
  if(!names.length)return;
  const {data,error}=await supabase.from("profiles").select("id,username").in("username",names);
  if(error){toast(error.message);return;}
  const found=new Set((data||[]).map(x=>x.username));
  const missing=names.filter(x=>!found.has(x));
  if(missing.length){toast("Usernames not found: "+missing.join(", "));return;}
  if(data.length<2){toast("Add at least two other members for a group.");return;}
  const title=prompt("Group name:")||"ZYNK Group";
  await startConversation(data.map(x=>x.id),title);
}
function subscribeIncomingCalls(){
  state.callChannel=supabase.channel("incoming-calls-"+state.user.id)
    .on("postgres_changes",{event:"INSERT",schema:"public",table:"call_signals",filter:"recipient_id=eq."+state.user.id},async payload=>{
      const signal=payload.new;
      if(signal.signal_type==="offer"&&!state.call){
        const {data:call}=await supabase.from("call_sessions").select("id,call_type,conversation_id,started_by").eq("id",signal.call_id).maybeSingle();
        if(!call)return;
        const {data:peer}=await supabase.from("profiles").select("id,username,display_name").eq("id",signal.sender_id).maybeSingle();
        state.incomingCall={signal,call,peer};
        $("call-title").textContent=(peer?.display_name||peer?.username||"Someone")+" is calling";
        $("call-subtitle").textContent=call.call_type==="video"?"Incoming video call":"Incoming audio call";
        $("call-label").textContent="INCOMING CALL";
        $("accept-call").hidden=false;$("mute-call").hidden=true;$("camera-call").hidden=true;
        $("call-modal").hidden=false;
      }else if(state.call&&signal.call_id===state.call.id){await handleCallSignal(signal);}
    }).subscribe(status=>{
      if(status==="CHANNEL_ERROR"||status==="TIMED_OUT")toast("Call notifications are offline. Refresh ZYNK and try again.");
    });
}
async function startCall(type){
  const c=state.conversations.find(x=>x.id===state.activeId),peer=conversationPeer(c);
  if(!peer){toast("Calls are available in one-to-one chats.");return;}
  try{
    state.callType=type;state.remoteStream=new MediaStream();state.queuedCandidates=[];
    if(!window.isSecureContext||!navigator.mediaDevices?.getUserMedia)throw new Error("Camera and microphone access requires HTTPS. Open ZYNK using its https:// address and allow browser permissions.");
    state.localStream=await navigator.mediaDevices.getUserMedia({audio:true,video:type==="video"});
    $("local-video").srcObject=state.localStream;$("local-video").style.display=type==="video"?"block":"none";
    $("remote-video").style.display=type==="video"?"block":"none";
    const {data:call,error}=await supabase.from("call_sessions").insert({conversation_id:state.activeId,started_by:state.user.id,call_type:type,status:"ringing"}).select().single();
    if(error)throw error;state.call={id:call.id,peerId:peer.id,initiator:true};
    await setupPeer();
    const offer=await state.peer.createOffer();await state.peer.setLocalDescription(offer);
    await sendSignal(peer.id,"offer",offer);
    showCall("Calling "+profileName(peer),"RINGING");
    $("accept-call").hidden=true;$("mute-call").hidden=false;$("camera-call").hidden=type!=="video";
  }catch(error){
    if(state.call?.id)await supabase.from("call_sessions").update({status:"failed",ended_at:new Date().toISOString()}).eq("id",state.call.id);
    cleanupCall();toast("Could not start call: "+(error.message||"Check microphone/camera permission."));
  }
}
async function setupPeer(){
  const stunServer={urls:"stun:stun.l.google.com:19302"};
  let iceServers=[stunServer];
  const {data,error}=await supabase.functions.invoke("turn-credentials");
  if(error){
    console.warn("ZYNK TURN credentials unavailable:",error.message);
    toast("TURN relay is not configured yet. Calls may fail between some networks.");
  }else if(Array.isArray(data?.iceServers)&&data.iceServers.some(server=>server?.urls)){
    iceServers=[stunServer,...data.iceServers];
  }else{
    toast("TURN relay returned no usable servers. Calls may not connect on restricted networks.");
  }
  state.peer=new RTCPeerConnection({iceServers});
  state.localStream?.getTracks().forEach(track=>state.peer.addTrack(track,state.localStream));
  state.peer.ontrack=event=>{
    const stream=event.streams?.[0];
    if(stream)$("remote-video").srcObject=stream;
    else if(event.track){state.remoteStream.addTrack(event.track);$("remote-video").srcObject=state.remoteStream;}
    $("remote-video").play?.().catch(()=>{});
  };
  state.peer.onicecandidate=event=>{
    if(event.candidate&&state.call)sendSignal(state.call.peerId,"ice-candidate",event.candidate.toJSON()).catch(error=>toast("Network setup failed: "+error.message));
  };
  state.peer.onconnectionstatechange=()=>{
    if(!state.peer)return;
    if(state.peer.connectionState==="connected")$("call-subtitle").textContent="Connected";
    if(state.peer.connectionState==="failed")toast("Call could not connect. A TURN relay may be required on this network.");
    if(state.peer.connectionState==="disconnected")$("call-subtitle").textContent="Reconnecting…";
  };
}
async function sendSignal(recipientId,type,payload=null){
  const {error}=await supabase.from("call_signals").insert({call_id:state.call.id,sender_id:state.user.id,recipient_id:recipientId,signal_type:type,payload});
  if(error)throw error;
}
async function handleCallSignal(signal){
  if(!state.call||signal.call_id!==state.call.id)return;
  try{
    if(signal.signal_type==="answer"&&state.call.initiator&&state.peer){
      await state.peer.setRemoteDescription(new RTCSessionDescription(signal.payload));
      for(const candidate of state.queuedCandidates)await state.peer.addIceCandidate(new RTCIceCandidate(candidate));
      state.queuedCandidates=[];
      await supabase.from("call_sessions").update({status:"accepted",accepted_at:new Date().toISOString()}).eq("id",state.call.id);
      $("call-subtitle").textContent="Connecting…";
    }else if(signal.signal_type==="ice-candidate"){
      if(state.peer?.remoteDescription)await state.peer.addIceCandidate(new RTCIceCandidate(signal.payload));
      else state.queuedCandidates.push(signal.payload);
    }else if(signal.signal_type==="hangup"||signal.signal_type==="decline"){
      toast(signal.signal_type==="decline"?"Call declined.":"Call ended.");
      cleanupCall();
    }
  }catch(error){toast("Call setup error: "+(error.message||"Please try again."));}
}
async function acceptCall(){
  const incoming=state.incomingCall;if(!incoming)return;
  try{
    state.callType=incoming.call.call_type;state.call={id:incoming.call.id,peerId:incoming.signal.sender_id,initiator:false};state.queuedCandidates=[];
    if(!window.isSecureContext||!navigator.mediaDevices?.getUserMedia)throw new Error("Camera and microphone access requires HTTPS. Open ZYNK using its https:// address and allow browser permissions.");
    state.localStream=await navigator.mediaDevices.getUserMedia({audio:true,video:state.callType==="video"});
    state.remoteStream=new MediaStream();$("local-video").srcObject=state.localStream;
    $("local-video").style.display=state.callType==="video"?"block":"none";$("remote-video").style.display=state.callType==="video"?"block":"none";
    await setupPeer();await state.peer.setRemoteDescription(new RTCSessionDescription(incoming.signal.payload));
    // ICE candidates may arrive while the incoming-call prompt is still open.
    const {data:earlySignals}=await supabase.from("call_signals").select("payload")
      .eq("call_id",state.call.id).eq("recipient_id",state.user.id).eq("signal_type","ice-candidate");
    for(const item of (earlySignals||[]))state.queuedCandidates.push(item.payload);
    for(const c of state.queuedCandidates)await state.peer.addIceCandidate(new RTCIceCandidate(c));state.queuedCandidates=[];
    const answer=await state.peer.createAnswer();await state.peer.setLocalDescription(answer);await sendSignal(state.call.peerId,"answer",answer);
    await supabase.from("call_sessions").update({status:"accepted",accepted_at:new Date().toISOString()}).eq("id",state.call.id);
    $("accept-call").hidden=true;$("mute-call").hidden=false;$("camera-call").hidden=state.callType!=="video";$("call-subtitle").textContent="Connecting…";
    state.incomingCall=null;
  }catch(error){
    if(state.call?.id)await supabase.from("call_sessions").update({status:"failed",ended_at:new Date().toISOString()}).eq("id",state.call.id);
    toast("Could not accept call: "+error.message);cleanupCall();
  }
}
async function declineCall(){
  if(state.incomingCall){
    const {signal,call}=state.incomingCall;
    await supabase.from("call_signals").insert({call_id:call.id,sender_id:state.user.id,recipient_id:signal.sender_id,signal_type:"decline"});
    await supabase.from("call_sessions").update({status:"declined",ended_at:new Date().toISOString()}).eq("id",call.id);
  }
  state.incomingCall=null;cleanupCall(false);
}
function showCall(title,label){$("call-title").textContent=title;$("call-label").textContent=label;$("call-subtitle").textContent="Connecting peer-to-peer";$("call-modal").hidden=false;}
async function endCall(){
  if(state.call){try{await sendSignal(state.call.peerId,"hangup");await supabase.from("call_sessions").update({status:"ended",ended_at:new Date().toISOString()}).eq("id",state.call.id);}catch{}}
  cleanupCall();
}
function cleanupCall(close=true){
  state.localStream?.getTracks().forEach(t=>t.stop());state.peer?.close();
  state.localStream=null;state.remoteStream=null;state.peer=null;state.call=null;state.incomingCall=null;state.queuedCandidates=[];
  $("local-video").srcObject=null;$("remote-video").srcObject=null;$("accept-call").hidden=true;$("mute-call").hidden=false;$("camera-call").hidden=false;
  if(close)$("call-modal").hidden=true;
}

const SOCIAL_BUCKET="zynk-social-media";
const mediaAllowed=["image/jpeg","image/png","image/webp","image/gif","video/mp4","video/webm"];
const mediaKind=(file)=>file.type.startsWith("image/")?"image":"video";
async function signedSocialUrl(path){
  const {data,error}=await supabase.storage.from(SOCIAL_BUCKET).createSignedUrl(path,3600);
  if(error) throw error;
  return data.signedUrl;
}
async function uploadSocialFile(file,folder){
  if(!file||!mediaAllowed.includes(file.type))throw new Error("Choose a JPG, PNG, WEBP, GIF, MP4 or WEBM file.");
  if(file.size>50*1024*1024)throw new Error("Please choose a file smaller than 50 MB.");
  const safeName=file.name.replace(/[^a-zA-Z0-9._-]/g,"_");
  const path=state.user.id+"/"+folder+"/"+crypto.randomUUID()+"-"+safeName;
  const {error}=await supabase.storage.from(SOCIAL_BUCKET).upload(path,file,{upsert:false,contentType:file.type});
  if(error)throw error;
  return path;
}
function subscribeSocialUpdates(){
  supabase.channel("zynk-social-feed-"+state.user.id)
    .on("postgres_changes",{event:"*",schema:"public",table:"posts"},()=>loadFeed())
    .on("postgres_changes",{event:"*",schema:"public",table:"post_likes"},()=>loadFeed())
    .on("postgres_changes",{event:"*",schema:"public",table:"comments"},()=>loadFeed())
    .on("postgres_changes",{event:"*",schema:"public",table:"stories"},()=>loadStories())
    .subscribe();
}
async function loadFeed(){
  const box=$("feed-list");
  if(!box)return;
  box.innerHTML='<p class="empty">Loading community posts…</p>';
  const {data:saves,error:saveError}=await supabase.from("post_saves").select("post_id").eq("user_id",state.user.id);
  if(saveError){box.innerHTML='<p class="empty">Could not load your Vault: '+escapeHtml(saveError.message)+'</p>';return;}
  state.savedPostIds=(saves||[]).map(x=>x.post_id);
  let query=supabase.from("posts")
    .select("id,user_id,caption,media_url,media_type,is_reel,created_at,profiles!posts_user_id_fkey(id,username,display_name,avatar_url)")
    .order("created_at",{ascending:false}).limit(40);
  if(state.feedMode==="saved"){
    if(!state.savedPostIds.length){
      box.innerHTML='<div class="feed-empty"><span>✧</span><strong>Your Vault is ready</strong><small>Save posts you love and find them here anytime.</small></div>';return;
    }
    query=query.in("id",state.savedPostIds);
  }else{
    query=query.eq("is_reel",state.feedMode==="reels");
  }
  const {data:posts,error}=await query;
  if(error){box.innerHTML='<p class="empty">Could not load posts: '+escapeHtml(error.message)+'</p>';return;}
  if(!posts?.length){box.innerHTML='<div class="feed-empty"><span>✧</span><strong>'+ (state.feedMode==="reels"?"No reels yet":"Your feed is waiting for its first post")+'</strong><small>Share a photo or video to get the community started.</small></div>';return;}
  const ids=posts.map(p=>p.id);
  const [likesRes,commentsRes]=await Promise.all([
    supabase.from("post_likes").select("post_id,user_id").in("post_id",ids),
    supabase.from("comments").select("post_id,user_id,content,created_at").in("post_id",ids).order("created_at",{ascending:false})
  ]);
  const likes=likesRes.data||[],comments=commentsRes.data||[];
  const userIds=[...new Set(comments.map(c=>c.user_id))];
  let people={};
  if(userIds.length){
    const {data}=await supabase.from("profiles").select("id,username,display_name").in("id",userIds);
    (data||[]).forEach(p=>people[p.id]=p);
  }
  box.innerHTML="";
  for(const post of posts){
    const card=document.createElement("article");card.className="feed-post";
    const person=post.profiles||{};
    const postLikes=likes.filter(x=>x.post_id===post.id);
    const postComments=comments.filter(x=>x.post_id===post.id);
    const liked=postLikes.some(x=>x.user_id===state.user.id);
    let media="";
    if(post.media_url){
      try{
        const url=await signedSocialUrl(post.media_url);
        media=post.media_type==="video"
          ? '<video class="feed-media" src="'+escapeHtml(url)+'" controls playsinline preload="metadata"></video>'
          : '<img class="feed-media" src="'+escapeHtml(url)+'" alt="Post shared by '+escapeHtml(profileName(person))+'">';
      }catch{media='<div class="media-unavailable">Media is unavailable</div>';}
    }
    const commentPreview=postComments.slice(0,2).reverse().map(c=>'<p class="comment-line"><b>'+escapeHtml(profileName(people[c.user_id]))+'</b> '+escapeHtml(c.content)+'</p>').join("");
    card.innerHTML='<header class="feed-post-head"><div class="avatar">'+avatarMarkup(person)+'</div><div class="feed-author"><strong>'+escapeHtml(profileName(person))+'</strong><small>@'+escapeHtml(person.username||"member")+' · '+formatDate(post.created_at)+'</small></div>'+(post.is_reel?'<span class="reel-label">REEL</span>':'')+'</header>'+
      (media?'<div class="feed-media-wrap">'+media+'</div>':'')+
      '<div class="feed-post-body">'+(post.caption?'<p class="feed-caption">'+escapeHtml(post.caption)+'</p>':'')+
      '<div class="feed-actions"><button class="feed-action '+(liked?'liked':'')+'" data-like="'+post.id+'" type="button">'+(liked?'♥':'♡')+' <span>'+postLikes.length+'</span></button><button class="feed-action" data-comment="'+post.id+'" type="button">▢ <span>'+postComments.length+' comments</span></button><button class="feed-action vault-action '+(state.savedPostIds.includes(post.id)?'saved':'')+'" data-save="'+post.id+'" type="button">'+(state.savedPostIds.includes(post.id)?'◆ Saved':'◇ Save')+'</button></div>'+
      '<div class="comment-preview">'+commentPreview+'</div><form class="comment-form" data-comment-form="'+post.id+'"><input name="content" maxlength="500" placeholder="Add a comment…" required><button type="submit">Post</button></form></div>';
    box.appendChild(card);
  }
}

async function toggleSavePost(postId){
  const saved=state.savedPostIds.includes(postId);
  const result=saved
    ?await supabase.from("post_saves").delete().eq("user_id",state.user.id).eq("post_id",postId)
    :await supabase.from("post_saves").insert({user_id:state.user.id,post_id:postId});
  if(result.error){toast(result.error.message);return;}
  toast(saved?"Removed from your Vault.":"Saved to your Vault.");
  await loadFeed();
}
async function loadCreatorSnapshot(){
  const [posts,follows]=await Promise.all([
    supabase.from("posts").select("id",{count:"exact",head:true}).eq("user_id",state.user.id),
    supabase.from("follows").select("follower_id",{count:"exact",head:true}).eq("following_id",state.user.id).eq("status","accepted")
  ]);
  $("stat-posts").textContent=posts.count??"0";
  $("stat-followers").textContent=follows.count??"0";
  const {data:ownPosts}=await supabase.from("posts").select("id").eq("user_id",state.user.id).limit(500);
  const ids=(ownPosts||[]).map(p=>p.id);
  if(!ids.length){$("stat-likes").textContent="0";return;}
  const likes=await supabase.from("post_likes").select("post_id",{count:"exact",head:true}).in("post_id",ids);
  $("stat-likes").textContent=likes.count??"0";
}
function renderDailyPulse(){
  const prompts=[
    "What is one small win you had today?",
    "What skill would you love to learn next?",
    "Share a place that makes you feel inspired.",
    "What is one idea you wish more people explored?",
    "What song, book or film changed your perspective?",
    "What are you curious about this week?",
    "Describe today in three words."
  ];
  const day=Math.floor(Date.now()/86400000);
  $("pulse-question").textContent=prompts[day%prompts.length];
}

function formatDate(value){
  const date=new Date(value);
  return date.toLocaleDateString([], {month:"short",day:"numeric"})+" · "+date.toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"});
}
async function loadStories(){
  const box=$("story-list");if(!box)return;
  const {data,error}=await supabase.from("stories")
    .select("id,user_id,media_url,media_type,created_at,expires_at,profiles!stories_user_id_fkey(id,username,display_name,avatar_url)")
    .gt("expires_at",new Date().toISOString()).order("created_at",{ascending:true}).limit(60);
  if(error){box.innerHTML='<p class="empty">Could not load stories.</p>';return;}
  state.stories=data||[];
  const own=state.stories.filter(s=>s.user_id===state.user.id);
  box.innerHTML='<button class="story-item own-story" id="own-story-add" type="button"><span class="story-ring"><span>＋</span></span><small>Your story</small></button>'+
    state.stories.filter(s=>s.user_id!==state.user.id).map((s)=>'<button class="story-item" data-story="'+s.id+'" type="button"><span class="story-ring"><span class="story-avatar">'+avatarMarkup(s.profiles)+'</span></span><small>'+escapeHtml(profileName(s.profiles))+'</small></button>').join("");
  $("own-story-add").addEventListener("click",()=>$("story-file").click());
  box.querySelectorAll("[data-story]").forEach(b=>b.addEventListener("click",()=>viewStory(b.dataset.story)));
  if(own.length)$("own-story-add").querySelector("small").textContent="Your story · "+own.length;
}
async function viewStory(id){
  const story=state.stories.find(s=>s.id===id);if(!story)return;
  try{
    const url=await signedSocialUrl(story.media_url);
    $("story-viewer-content").innerHTML=story.media_type==="video"
      ?'<video src="'+escapeHtml(url)+'" controls autoplay playsinline></video>'
      :'<img src="'+escapeHtml(url)+'" alt="Story">';
    $("story-viewer").hidden=false;
  }catch(error){toast("Could not open story: "+error.message);}
}
async function publishPost(event){
  event.preventDefault();
  const file=$("post-file").files[0],caption=$("post-caption").value.trim(),isReel=$("post-is-reel").checked;
  if(!file&&!caption){toast("Add a caption or choose a photo/video.");return;}
  if(isReel&&(!file||!file.type.startsWith("video/"))){toast("A Reel needs a video file.");return;}
  $("publish-post").disabled=true;
  try{
    let media_url=null,media_type=null;
    if(file){media_url=await uploadSocialFile(file,"posts");media_type=mediaKind(file);}
    const {error}=await supabase.from("posts").insert({user_id:state.user.id,caption:caption||null,media_url,media_type,visibility:"public",is_reel:isReel});
    if(error)throw error;
    $("post-form").reset();$("post-file-name").textContent="Share a moment with your people";
    toast(isReel?"Your Reel is live!":"Your post is live!");
    await loadFeed();
  }catch(error){toast(error.message||"Could not publish this post.");}
  finally{$("publish-post").disabled=false;}
}
async function publishStory(event){
  const file=event.target.files[0];if(!file)return;
  try{
    const media_url=await uploadSocialFile(file,"stories");
    const {error}=await supabase.from("stories").insert({user_id:state.user.id,media_url,media_type:mediaKind(file),visibility:"public",expires_at:new Date(Date.now()+24*60*60*1000).toISOString()});
    if(error)throw error;
    toast("Your story is live for 24 hours.");await loadStories();
  }catch(error){toast(error.message||"Could not publish story.");}
  finally{event.target.value="";}
}
async function togglePostLike(postId,button){
  const {data:existing,error:findError}=await supabase.from("post_likes").select("post_id").eq("post_id",postId).eq("user_id",state.user.id).maybeSingle();
  if(findError){toast(findError.message);return;}
  const result=existing
    ?await supabase.from("post_likes").delete().eq("post_id",postId).eq("user_id",state.user.id)
    :await supabase.from("post_likes").insert({post_id:postId,user_id:state.user.id});
  if(result.error){toast(result.error.message);return;}
  await loadFeed();
}
async function submitComment(event){
  const form=event.target.closest("[data-comment-form]");if(!form)return;
  event.preventDefault();
  const postId=form.dataset.commentForm,content=new FormData(form).get("content")?.toString().trim();
  if(!content)return;
  const {error}=await supabase.from("comments").insert({post_id:postId,user_id:state.user.id,content});
  if(error){toast(error.message);return;}
  form.reset();await loadFeed();
}

$("message-form").addEventListener("submit",sendMessage);
$("user-search").addEventListener("input",e=>{clearTimeout(userSearchTimer);const value=e.target.value;userSearchTimer=setTimeout(()=>searchUsers(value),250);});
$("user-search").addEventListener("keydown",e=>{if(e.key==="Escape"){$("user-search").value="";searchUsers("");}});
document.addEventListener("click",e=>{if(!e.target.closest(".header-actions")&&!e.target.closest("#search-results")){const results=$("search-results");if(results)results.hidden=true;}});
$("post-form").addEventListener("submit",publishPost);
$("post-file").addEventListener("change",e=>$("post-file-name").textContent=e.target.files[0]?.name||"Share a moment with your people");
$("story-file").addEventListener("change",publishStory);
$("close-story").addEventListener("click",()=>{$("story-viewer").hidden=true;$("story-viewer-content").innerHTML="";});
$("feed-list").addEventListener("click",e=>{
  const like=e.target.closest("[data-like]");if(like)togglePostLike(like.dataset.like,like);
  const save=e.target.closest("[data-save]");if(save)toggleSavePost(save.dataset.save);
  const comment=e.target.closest("[data-comment]");if(comment)comment.closest(".feed-post")?.querySelector("input[name=content]")?.focus();
});
$("feed-list").addEventListener("submit",submitComment);
document.querySelectorAll("[data-feed]").forEach(button=>button.addEventListener("click",()=>{
  state.feedMode=button.dataset.feed;
  document.querySelectorAll("[data-feed]").forEach(x=>x.classList.toggle("active",x===button));
  loadFeed();
}));
$("new-chat").addEventListener("click",()=>{$("user-search").focus();toast("Search for a username above, then select the person.");});
$("new-group").addEventListener("click",newGroup);
$("pulse-create").addEventListener("click",()=>{
  $("post-caption").value=$("pulse-question").textContent+"\\n";
  $("post-caption").focus();
  $("post-form").scrollIntoView({behavior:"smooth",block:"center"});
});
$("attachment").addEventListener("change",e=>$("attachment-name").textContent=e.target.files[0]?.name||"");
$("logout").addEventListener("click",async()=>{await supabase.auth.signOut();location.href="./login.html";});
$("audio-call").addEventListener("click",()=>startCall("audio"));
$("video-call").addEventListener("click",()=>startCall("video"));
$("accept-call").addEventListener("click",acceptCall);
$("end-call").addEventListener("click",()=>state.incomingCall?declineCall():endCall());
$("mute-call").addEventListener("click",()=>{state.muted=!state.muted;state.localStream?.getAudioTracks().forEach(t=>t.enabled=!state.muted);$("mute-call").textContent=state.muted?"Unmute mic":"Mute mic";});
$("camera-call").addEventListener("click",()=>{state.cameraOff=!state.cameraOff;state.localStream?.getVideoTracks().forEach(t=>t.enabled=!state.cameraOff);$("camera-call").textContent=state.cameraOff?"Camera on":"Camera off";});
init().catch(error=>toast(error.message||"ZYNK could not start."));
