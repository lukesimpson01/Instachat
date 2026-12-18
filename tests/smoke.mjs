import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

const directory = await mkdtemp(join(tmpdir(), "instachat-smoke-"));
const portProbe = createServer();
await new Promise((resolve, reject) => {
  portProbe.once("error", reject);
  portProbe.listen(0, "127.0.0.1", resolve);
});
const address = portProbe.address();
if (!address || typeof address === "string") throw new Error("Could not reserve a local port.");
const port = address.port;
await new Promise(resolve => portProbe.close(resolve));

const baseUrl = "http://127.0.0.1:" + port;
const env = {
  ...process.env,
  NODE_ENV: "production",
  PORT: String(port),
  SQLITE_PATH: join(directory, "smoke.sqlite"),
  DEEPSEEK_API_KEY: ""
};
delete env.PROVIDER_ENCRYPTION_KEY;

const server = spawn(process.execPath, ["dist-server/server/index.js"], {
  cwd: process.cwd(),
  env,
  stdio: ["ignore", "pipe", "pipe"]
});
let serverOutput = "";
server.stdout.on("data", chunk => { serverOutput += String(chunk); });
server.stderr.on("data", chunk => { serverOutput += String(chunk); });

let cookie = "";
async function call(path, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  if (cookie) headers.Cookie = cookie;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(baseUrl + path, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  const raw = await response.text();
  let data = {};
  if (raw) {
    try { data = JSON.parse(raw); }
    catch { throw new Error("Expected JSON from " + path + ", got: " + raw.slice(0, 240)); }
  }
  if (!response.ok) {
    throw new Error((options.method ?? "GET") + " " + path + " returned " + response.status + ": " + (data.error ?? raw));
  }
  return data;
}

async function waitForServer() {
  let lastError = "server did not become ready";
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (server.exitCode !== null) throw new Error("Server exited early: " + serverOutput);
    try {
      const response = await fetch(baseUrl + "/api/health");
      if (response.ok) return;
      lastError = "health endpoint returned " + response.status;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(200);
  }
  throw new Error("Server startup timed out: " + lastError + "\n" + serverOutput);
}

try {
  await waitForServer();
  const htmlResponse = await fetch(baseUrl + "/");
  const html = await htmlResponse.text();
  if (!htmlResponse.ok || !html.includes("InstaChat")) throw new Error("Production frontend was not served.");

  const username = "ci_" + String(process.pid);
  const registration = await fetch(baseUrl + "/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, displayName: "CI Smoke User", password: "a-long-password-123" })
  });
  if (registration.status !== 201) throw new Error("Registration failed: " + await registration.text());
  const setCookie = registration.headers.getSetCookie?.()[0] ?? registration.headers.get("set-cookie");
  if (!setCookie) throw new Error("Registration did not issue a session cookie.");
  cookie = setCookie.split(";")[0];

  const me = await call("/api/auth/me");
  if (me.user?.username !== username) throw new Error("Authenticated session did not resolve to the new user.");

  const post = await call("/api/posts", {
    method: "POST",
    body: { content: "InstaChat production smoke test post." }
  });
  const feed = await call("/api/feed");
  if (!feed.posts?.some(item => item.id === post.id)) throw new Error("Published post was not returned by the feed.");

  const like = await call("/api/posts/" + post.id + "/like", { method: "POST", body: {} });
  if (like.liked !== true || like.likeCount !== 1) throw new Error("Post like did not persist.");

  await call("/api/posts/" + post.id + "/comments", {
    method: "POST",
    body: { content: "Smoke test comment." }
  });
  const comments = await call("/api/posts/" + post.id + "/comments");
  if (comments.comments?.length !== 1) throw new Error("Comment did not persist.");

  const postDetail = await call("/api/posts/" + post.id);
  if (postDetail.post?.id !== post.id || postDetail.comments?.length !== 1) {
    throw new Error("Post detail did not return the original post and its comment thread.");
  }

  const postLikes = await call("/api/posts/" + post.id + "/likes");
  if (!postLikes.likes?.some(item => item.actorType === "user" && item.id === me.user.id)) {
    throw new Error("Post likes did not expose the accounts that liked the post.");
  }
  const postViews = await call("/api/posts/" + post.id + "/views");
  if (!postViews.views?.some(item => item.viewerType === "user" && item.id === me.user.id)) {
    throw new Error("Post insights did not expose the accounts that viewed the post.");
  }
  const accountInsights = await call("/api/users/" + me.user.id + "/insights");
  if (typeof accountInsights.summary?.postViews !== "number" || typeof accountInsights.summary?.profileVisits !== "number") {
    throw new Error("Profile insights summary did not return post and profile-view metrics.");
  }

  const imagePost = await call("/api/posts", {
    method: "POST", body: { content: "A post with a real uploaded image.", mediaKind: "upload" }
  });
  const mediaOnlyPost = await call("/api/posts", {
    method: "POST", body: { content: "", mediaKind: "upload" }
  });
  if (!mediaOnlyPost.id) throw new Error("A media-only post was rejected without a caption.");
  const imageAsset = await call("/api/assets/upload", { method: "POST", body: {
    mimeType: "image/png", dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/S3sAAAAASUVORK5CYII=",
    targetType: "post", targetId: imagePost.id, attribution: "CI post image"
  }});
  const imagePostDetail = await call("/api/posts/" + imagePost.id);
  if (imagePostDetail.post?.mediaKind !== "upload" || !imagePostDetail.post?.mediaUrl || imageAsset.assetType !== "post_image") {
    throw new Error("A real image attachment was not persisted on its post.");
  }
  await call("/api/assets/upload", { method: "POST", body: {
    mimeType: "image/png", dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/S3sAAAAASUVORK5CYII=",
    targetType: "post", targetId: mediaOnlyPost.id, attribution: "CI media-only image"
  }});
  const mediaOnlyDetail = await call("/api/posts/" + mediaOnlyPost.id);
  if (mediaOnlyDetail.post?.content !== "" || mediaOnlyDetail.post?.mediaKind !== "upload" || !mediaOnlyDetail.post?.mediaUrl) {
    throw new Error("A media-only post did not keep its uploaded image.");
  }
  const mockImagePost = await call("/api/posts", {
    method: "POST", body: { content: "A mock image post.", mediaKind: "prompt", imagePrompt: "A candid photo of a harbour at blue hour." }
  });
  const mockVisualOnlyPost = await call("/api/posts", {
    method: "POST", body: { content: "", mediaKind: "prompt", imagePrompt: "A red bicycle leaning against a brick wall in afternoon light." }
  });
  if (!mockVisualOnlyPost.id) throw new Error("A mock-visual-only post was rejected without a caption.");
  const mockImageDetail = await call("/api/posts/" + mockImagePost.id);
  if (mockImageDetail.post?.mediaKind !== "prompt" || !mockImageDetail.post?.imagePrompt?.includes("harbour")) {
    throw new Error("A text-described mock image attachment was not persisted.");
  }
  const accountDetail = await call("/api/users/" + me.user.id);
  if (accountDetail.user?.id !== me.user.id || !accountDetail.posts?.some(item => item.id === post.id)) {
    throw new Error("Account detail did not return the user's accessible posts.");
  }

  const story = await call("/api/stories", {
    method: "POST",
    body: { content: "Smoke test story.", background: "#1877F2", audience: "public" }
  });
  const stories = await call("/api/stories");
  if (!stories.stories?.length) throw new Error("Story did not persist.");
  await call("/api/stories/" + story.id + "/view", { method: "POST", body: {} });
  const storyReaction = await call("/api/stories/" + story.id + "/react", { method: "POST", body: { reaction: "like" } });
  if (!storyReaction.reacted) throw new Error("Story reaction did not persist.");
  const storyUnlike = await call("/api/stories/" + story.id + "/react", { method: "POST", body: { reaction: "like" } });
  if (storyUnlike.reacted) throw new Error("Tapping a story Like twice did not remove the reaction.");
  const storyLikeAgain = await call("/api/stories/" + story.id + "/react", { method: "POST", body: { reaction: "like" } });
  if (!storyLikeAgain.reacted) throw new Error("A removed story Like could not be added again.");
  const storiesAfterLike = await call("/api/stories");
  if (storiesAfterLike.stories?.find(item => item.id === story.id)?.myReaction !== "like") {
    throw new Error("The stories feed did not return the current user's selected reaction.");
  }
  const storyAnalytics = await call("/api/stories/" + story.id + "/analytics");
  if (!storyAnalytics.views?.some(item => item.viewerType === "user" && item.id === me.user.id) ||
      !storyAnalytics.reactions?.some(item => item.username === username)) {
    throw new Error("Story insights did not include its viewers and reactions.");
  }

  const world = await call("/api/worlds", {
    method: "POST",
    body: {
      name: "CI Test World",
      description: "A small world used to verify persisted generation jobs.",
      setting: "CI environment",
      genre: "Smoke test",
      timePeriod: "Present day",
      profile: { username: "ci_profile", displayName: "CI Profile", age: 25, bio: "A profile used by the smoke test.", avatarUrl: null }
    }
  });
  if (!world.worldId || !world.generation?.id) throw new Error("World creation did not persist a generation job.");
  const createdProfile = await call("/api/worlds/" + world.worldId + "/profile");
  if (createdProfile.profile?.username !== "ci_profile" || createdProfile.profile?.display_name !== "CI Profile" || createdProfile.profile?.age !== 25) {
    throw new Error("World-specific profile identity and age were not persisted: " + JSON.stringify(createdProfile.profile ?? null));
  }
  const savedProfiles = await call("/api/world-profiles");
  if (!savedProfiles.profiles?.some(item => item.worldId === world.worldId && item.username === "ci_profile")) throw new Error("Saved world profiles were not available for reuse.");

  let generation = null;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const result = await call("/api/generation/" + world.generation.id);
    generation = result.job;
    if (generation.status === "blocked" || generation.status === "failed" || generation.status === "completed") break;
    await delay(150);
  }
  if (generation?.status !== "blocked") {
    throw new Error("Without an AI key, world generation should stop in the explicit blocked state; received " + generation?.status);
  }
  const latest = await call("/api/generation/latest");
  if (latest.job?.id !== world.generation.id) throw new Error("Latest generation job could not be resumed.");

  const clockBefore = await call("/api/worlds/" + world.worldId + "/clock");
  await call("/api/worlds/" + world.worldId + "/clock/advance", { method: "POST", body: {} });
  const clockAfter = await call("/api/worlds/" + world.worldId + "/clock");
  const beforeTime = new Date(clockBefore.clock.currentDate + "T" + clockBefore.clock.currentTime + ":00.000Z");
  const afterTime = new Date(clockAfter.clock.currentDate + "T" + clockAfter.clock.currentTime + ":00.000Z");
  if (afterTime.getTime() - beforeTime.getTime() !== 60 * 60 * 1000) {
    throw new Error("World clock did not persist exactly one simulated hour.");
  }
  const worldDetail = await call("/api/worlds/" + world.worldId);
  if (!worldDetail.world?.name) throw new Error("Persisted world could not be loaded.");

  const worldPost = await call("/api/posts", {
    method: "POST", body: { content: "A durable post inside the CI world.", worldId: world.worldId }
  });
  await call("/api/posts/" + worldPost.id + "/like", { method: "POST", body: {} });
  await call("/api/posts/" + worldPost.id + "/comments", {
    method: "POST", body: { content: "A durable world comment." }
  });

  const simulation = await call("/api/settings/simulation");
  if (!simulation.settings?.autonomyEnabled) throw new Error("Simulation settings did not load defaults.");
  await call("/api/settings/simulation", { method: "PATCH", body: { socialFrequency: "low", proactiveDMs: false } });
  await call("/api/worlds/" + world.worldId + "/settings", { method: "PATCH", body: { clockEnabled: true, realMinutesPerGameHour: 60 } });

  const c1 = await call("/api/characters", { method: "POST", body: {
    name: "CI Character One", username: "ci_character_" + String(process.pid),
    bio: "A fictional character used in a test.", personality: "Friendly, curious and thoughtful."
  }});
  const c2 = await call("/api/characters", { method: "POST", body: {
    name: "CI Character Two", username: "ci_character_two_" + String(process.pid),
    bio: "Another fictional character used in a test.", personality: "Dry humour and a calm personality."
  }});
  await call("/api/worlds/" + world.worldId + "/characters", { method: "POST", body: { characterId: c1.id } });
  await call("/api/worlds/" + world.worldId + "/characters", { method: "POST", body: { characterId: c2.id } });
  const personalStory = await call("/api/stories", { method: "POST", body: { content: "A story for the character reply test." } });
  const storyFeed = await call("/api/stories");
  const storyTargets = storyFeed.stories?.find(item => item.id === personalStory.id)?.replyTargets ?? [];
  if (!storyTargets.some(item => item.id === c1.id)) throw new Error("Stories did not expose the user's available character reply targets.");
  const storyReply = await call("/api/stories/" + personalStory.id + "/reply", {
    method: "POST", body: { content: "That looks like a great day.", characterId: c1.id }
  });
  if (!storyReply.conversationId || !storyReply.messageId) throw new Error("Story reply did not create a character conversation.");
  const replyMessages = await call("/api/conversations/" + storyReply.conversationId + "/messages");
  if (!replyMessages.messages?.some(item => item.id === storyReply.messageId && item.sharedType === "story" && item.sharedId === personalStory.id)) {
    throw new Error("Story reply was not persisted with its story context.");
  }

  const firstEntry = await call("/api/world-session/enter", {
    method: "POST", body: { worldId: world.worldId }
  });
  if (firstEntry.world?.id !== world.worldId || firstEntry.godfather?.username !== "godfather") {
    throw new Error("World entry did not restore the world and Godfather identity.");
  }
  const godfatherIntro = await call("/api/conversations/" + firstEntry.godfather.conversationId + "/messages");
  if (!godfatherIntro.messages?.some(item => item.senderType === "character" && /Matrix/i.test(item.content))) {
    throw new Error("Godfather's first world-entry introduction was not delivered.");
  }
  const targetedInstruction = await call("/api/conversations/" + firstEntry.godfather.conversationId + "/messages", {
    method:"POST",body:{content:"Please pay attention to this character in my next instruction.",targetType:"character",targetId:c1.id}
  });
  const targetedMessages = await call("/api/conversations/" + firstEntry.godfather.conversationId + "/messages");
  const targetMessage = targetedMessages.messages?.find(item=>item.id===targetedInstruction.id);
  if(targetMessage?.sharedType!=="character_target"||targetMessage.sharedId!==c1.id){
    throw new Error("Explicit @-style character targeting was not persisted in Godfather's conversation.");
  }
  const enteredWorldDetail=await call("/api/worlds/"+world.worldId);
  if(!enteredWorldDetail.characters?.some(item=>item.id===c1.id&&item.role==="main")){
    throw new Error("A directly targeted stranger was not promoted into the recurring main cast.");
  }
  const activeSession = await call("/api/world-session");
  if (activeSession.session?.worldId !== world.worldId) throw new Error("Active world session was not persisted.");
  const visitsAfterEntry = await call("/api/users/" + me.user.id + "/insights");
  const visitedCharacterIds = new Set((visitsAfterEntry.profileVisitors ?? []).filter(item => item.viewerType === "character").map(item => item.id));
  if (!visitedCharacterIds.has(c1.id) || !visitedCharacterIds.has(c2.id)) {
    throw new Error("Entering a world did not seed main characters into the profile visitor list.");
  }
  const firstExit = await call("/api/world-session/exit", { method: "POST", body: {} });
  if (!firstExit.saved || firstExit.savepoint?.counts?.posts < 1 || firstExit.savepoint?.counts?.messages < 1) {
    throw new Error("World exit did not save a checkpoint of posts and messages.");
  }
  const inactiveSession = await call("/api/world-session");
  if (inactiveSession.session?.worldId) throw new Error("World exit did not clear the active session.");
  const resumedEntry = await call("/api/world-session/enter", {
    method: "POST", body: { worldId: world.worldId }
  });
  const resumedMessages = await call("/api/conversations/" + resumedEntry.godfather.conversationId + "/messages");
  if (resumedMessages.messages?.filter(item => /Matrix/i.test(item.content)).length !== 1) {
    throw new Error("Resuming a world duplicated the first Godfather introduction.");
  }
  await call("/api/world-session/exit", { method: "POST", body: {} });

  const characterConversation = await call("/api/conversations", {
    method: "POST", body: { characterId: c1.id, title: c1.name }
  });
  const sharedPost = await call("/api/conversations/" + characterConversation.id + "/share-content", {
    method: "POST", body: { contentType: "post", contentId: post.id, note: "Look at this post." }
  });
  const conversationMessages = await call("/api/conversations/" + characterConversation.id + "/messages");
  const attachedPostMessage = conversationMessages.messages?.find(item => item.id === sharedPost.messageId);
  if (attachedPostMessage?.sharedType !== "post" || attachedPostMessage.sharedId !== post.id) {
    throw new Error("A shared post was not attached to the character DM.");
  }
  const sharedReferences = await call("/api/conversations/" + characterConversation.id + "/shared");
  if (!sharedReferences.items?.some(item => item.contentType === "post" && item.contentId === post.id)) {
    throw new Error("Shared content reference was not persisted for the conversation.");
  }

  const autonomy = await call("/api/worlds/" + world.worldId + "/characters/" + c1.id + "/autonomy");
  if (!autonomy.autonomy) throw new Error("Character autonomy defaults were not created.");
  await call("/api/worlds/" + world.worldId + "/characters/" + c1.id + "/autonomy", {
    method: "PATCH", body: { sociability: 61, initiative: 42, preferredTopics: ["music", "university"] }
  });
  await call("/api/worlds/" + world.worldId + "/characters/" + c1.id + "/relationships");
  await call("/api/characters/" + c1.id + "/memories?worldId=" + world.worldId);
  await call("/api/characters/" + c1.id + "/memories/search", {
    method: "POST", body: { worldId: world.worldId, query: "first conversation" }
  });

  const group = await call("/api/group-chats", { method: "POST", body: {
    worldId: world.worldId, title: "CI Group Chat",
    context: "Two fictional friends chatting after class.",
    characterIds: [c1.id, c2.id], autonomous: false, pace: "balanced",
    maxMessages: 5, participationMode: "participant"
  }});
  const groups = await call("/api/group-chats");
  if (!groups.groups?.some(item => item.id === group.id)) throw new Error("Group chat did not persist.");
  await call("/api/group-chats/" + group.id);
  await call("/api/group-chats/" + group.id, { method: "PATCH", body: { paused: true, pace: "slow" } });

  const activity = await call("/api/worlds/" + world.worldId + "/activities", {
    method: "POST", body: { title: "CI coffee meetup", description: "A fictional test activity.", characterIds: [c1.id] }
  });
  const activityList = await call("/api/worlds/" + world.worldId + "/activities");
  if (!activityList.activities?.some(item => item.id === activity.id)) throw new Error("Activity did not persist.");
  await call("/api/activities/" + activity.id + "/complete", { method: "POST", body: { outcome: "The characters met for coffee." }});

  const investigation = await call("/api/worlds/" + world.worldId + "/investigations", {
    method: "POST", body: { title: "CI fictional investigation", targetName: "The Blue Lantern", targetProfile: "A fictional target created only for this test." }
  });
  const investigationDetail = await call("/api/investigations/" + investigation.id);
  const firstClue = investigationDetail.clues?.[0];
  if (!firstClue) throw new Error("Investigation clues were not created.");
  await call("/api/investigations/" + investigation.id + "/clues/" + firstClue.id + "/solve", {
    method: "POST", body: { answer: "north station" }
  });
  const progression = await call("/api/progression");
  if (!progression.progression) throw new Error("Progression profile was not initialised.");

  const tinyPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/S3sAAAAASUVORK5CYII=";
  const asset = await call("/api/assets/upload", { method: "POST", body: {
    mimeType: "image/png", dataBase64: tinyPng, targetType: "character", targetId: c1.id, attribution: "CI test asset"
  }});
  const assetResponse = await fetch(baseUrl + asset.url);
  if (!assetResponse.ok) throw new Error("Uploaded avatar asset was not served.");
  await call("/api/assets/" + asset.assetId, { method: "DELETE" });

  const friendRegistration = await fetch(baseUrl + "/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "ci_friend_" + String(process.pid), displayName: "CI Friend", password: "a-long-password-456" })
  });
  if (friendRegistration.status !== 201) throw new Error("Second account registration failed.");
  const friendCookie = (friendRegistration.headers.getSetCookie?.()[0] ?? friendRegistration.headers.get("set-cookie") ?? "").split(";")[0];
  if (!friendCookie) throw new Error("Second account did not receive a session.");
  const friendRegistrationData = await friendRegistration.json();
  const friendId = friendRegistrationData.user?.id;
  if (!friendId) throw new Error("Second account did not return its account ID.");

  await call("/api/users/" + friendId + "/follow", { method: "POST", body: {} });
  const followerList = await call("/api/users/" + friendId + "/followers");
  if (!followerList.users?.some(item => item.id === me.user.id)) {
    throw new Error("Follower list did not include the newly-following account.");
  }
  const followingList = await call("/api/users/" + me.user.id + "/following");
  if (!followingList.users?.some(item => item.id === friendId)) {
    throw new Error("Following list did not include the followed account.");
  }

  const accountConversation = await call("/api/conversations", {
    method: "POST", body: { recipientUserId: friendId, title: "CI Account Share" }
  });
  const sharedAccount = await call("/api/conversations/" + accountConversation.id + "/share-content", {
    method: "POST", body: { contentType: "profile", contentId: friendId, note: "Here is an account." }
  });
  const accountMessages = await call("/api/conversations/" + accountConversation.id + "/messages");
  if (!accountMessages.messages?.some(item => item.id === sharedAccount.messageId && item.sharedType === "profile" && item.sharedId === friendId)) {
    throw new Error("An account profile was not attached to the direct message.");
  }

  const characterShare = await call("/api/conversations/" + characterConversation.id + "/share-content", {
    method: "POST", body: { contentType: "character", contentId: c2.id, note: "Meet this character." }
  });
  const characterMessages = await call("/api/conversations/" + characterConversation.id + "/messages");
  if (!characterMessages.messages?.some(item => item.id === characterShare.messageId && item.sharedType === "character" && item.sharedId === c2.id)) {
    throw new Error("A character account was not attached to the direct message.");
  }
  const invite = await call("/api/worlds/" + world.worldId + "/invites", {
    method: "POST", body: { username: "ci_friend_" + String(process.pid) }
  });
  const pendingInvites = await fetch(baseUrl + "/api/world-invites", { headers: { Cookie: friendCookie }});
  const inviteList = await pendingInvites.json();
  if (!inviteList.invites?.some(item => item.id === invite.inviteId)) throw new Error("World invitation was not delivered.");
  const accepted = await fetch(baseUrl + "/api/world-invites/" + invite.inviteId + "/respond", {
    method: "POST", headers: { Cookie: friendCookie, "Content-Type": "application/json" }, body: JSON.stringify({ accept: true })
  });
  if (!accepted.ok) throw new Error("World invitation could not be accepted.");
  const friendNotificationsResponse = await fetch(baseUrl + "/api/notifications", { headers: { Cookie: friendCookie }});
  const friendNotifications = await friendNotificationsResponse.json();
  if (!friendNotifications.notifications?.some(item => item.kind === "shared_content")) {
    throw new Error("Sharing an account did not create a recipient notification.");
  }
  const friendEntry = await fetch(baseUrl + "/api/world-session/enter", {
    method:"POST",headers:{Cookie:friendCookie,"Content-Type":"application/json"},body:JSON.stringify({worldId:world.worldId})
  });
  if (!friendEntry.ok) throw new Error("A world member could not enter the shared world.");
  const friendEntryData = await friendEntry.json();
  if (friendEntryData.godfather?.username !== "godfather") throw new Error("Shared-world Godfather context did not resolve for a member.");
  const friendExit = await fetch(baseUrl + "/api/world-session/exit", {
    method:"POST",headers:{Cookie:friendCookie,"Content-Type":"application/json"},body:JSON.stringify({})
  });
  if (!friendExit.ok) throw new Error("A world member could not save and exit the shared world.");
  const friendWorlds = await fetch(baseUrl + "/api/worlds", { headers: { Cookie: friendCookie }});
  const friendWorldList = await friendWorlds.json();
  if (!friendWorldList.worlds?.some(item => item.id === world.worldId)) throw new Error("Accepted shared world was not visible to its member.");

  const profile = await call("/api/profile", {
    method: "PATCH",
    body: { displayName: "Updated CI User", bio: "Profile smoke test.", avatarUrl: null }
  });
  if (profile.user?.display_name !== "Updated CI User") throw new Error("Profile update did not persist.");

  await call("/api/auth/logout", { method: "POST", body: {} });
  cookie = "";
  const restoredSession = await fetch(baseUrl + "/api/auth/me");
  const restoredSessionData = await restoredSession.json();
  const restoredCookie = restoredSession.headers.getSetCookie?.()[0] ?? restoredSession.headers.get("set-cookie");
  if (!restoredSession.ok || !restoredSessionData.user?.id || !restoredCookie || restoredCookie.split(";")[0] === setCookie.split(";")[0]) {
    throw new Error("Logout did not invalidate the previous session and restore a fresh local-first session.");
  }

  process.stdout.write("InstaChat runtime smoke test passed: frontend, local-first session restore, posts, image attachments, likes/views, comments, profile/story analytics, world profiles, stories, shared DMs, explicit Godfather character targeting, world entry/resume/exit, shared-world membership and generation.\n");
} catch (error) {
  process.stderr.write((error instanceof Error ? error.stack : String(error)) + "\n" + serverOutput);
  process.exitCode = 1;
} finally {
  server.kill("SIGTERM");
  await Promise.race([
    new Promise(resolve => server.once("exit", resolve)),
    delay(2000)
  ]);
  if (server.exitCode === null) server.kill("SIGKILL");
  await rm(directory, { recursive: true, force: true });
}
