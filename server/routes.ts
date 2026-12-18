import { Router } from "express";
import { z } from "zod";
import { db, newId, now } from "./db.js";
import { createSession, clearSessionCookie, logout, requireAuth, userFromRequest, authenticatedId } from "./auth.js";
import { hashPassword, verifyPassword } from "./security.js";
import { createGenerationJob, getGenerationJob, retryGenerationJob, streamEvents } from "./generation.js";
import { deleteProvider, listProviders, providerCatalog, saveProvider, testProvider, usageSummary, type ProviderInput } from "./ai.js";
import { boundedText } from "./logic.js";
import { enqueueCharacterReply } from "./messaging.js";
import { enqueueJob } from "./queue.js";
import { promoteCharacter,ensureCharacterSoul } from "./souls.js";
import { researchCharacterLinks } from "./knowledge.js";
import { isWorldMember, canReadPost } from "./permissions.js";


export const router = Router();

function getWorldProfile(worldId: string, userId: string) {
  let profile = db.prepare("SELECT user_id AS id,username,display_name,age,bio,avatar_url FROM world_profiles WHERE world_id=? AND user_id=?")
    .get(worldId,userId) as {id:string;username:string;display_name:string;age:number|null;bio:string;avatar_url:string|null}|undefined;
  if (!profile) {
    const account = userFromRequest(userId);
    if (!account) throw new Error("Local profile not found.");
    db.prepare("INSERT OR IGNORE INTO world_profiles (world_id,user_id,username,display_name,bio,avatar_url,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
      .run(worldId,userId,account.username,account.display_name,account.bio,account.avatar_url,now(),now());
    profile = db.prepare("SELECT user_id AS id,username,display_name,age,bio,avatar_url FROM world_profiles WHERE world_id=? AND user_id=?")
      .get(worldId,userId) as typeof profile;
  }
  return profile;
}

type PostRecord = { id:string; ownerId:string; worldId:string|null; content:string; visibility:string; createdAt:string; username:string; displayName:string; avatarUrl:string|null; actorType?:string; actorId?:string|null; mediaUrl?:string|null; imagePrompt?:string|null; mediaKind?:string|null; likeCount:number; commentCount:number; liked?:number; saved?:number };

function recordEvent(input: {
  worldId?: string | null; actorType: string; actorId: string; type: string;
  entityId?: string | null; visibility?: string; metadata?: Record<string, unknown>; deferProcessing?:boolean;
}) {
  const eventId=newId();
  db.prepare("INSERT INTO social_events (id,world_id,actor_type,actor_id,event_type,entity_id,visibility,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(eventId, input.worldId ?? null, input.actorType, input.actorId, input.type,
      input.entityId ?? null, input.visibility ?? "public", JSON.stringify(input.metadata ?? {}), now());
  if(input.worldId && input.actorType==="user" && !input.deferProcessing && ["post.created","comment.created","story.published"].includes(input.type)) {
    enqueueJob("social_event",{eventId},"social-event:"+eventId);
  }
}

const credentialsSchema = z.object({
  providerId: z.enum(["deepseek", "openai", "custom"]),
  label: z.string().max(80).optional(),
  apiKey: z.string().min(8).max(500),
  baseUrl: z.string().url().max(400).optional().or(z.literal("")),
  model: z.string().min(1).max(120),
  makeDefault: z.boolean().optional()
});

router.get("/health", (_req, res) => res.json({ ok: true, service: "instachat-api", time: now() }));

router.post("/auth/register", (req, res) => {
  const parsed = z.object({
    username: z.string().trim().min(3).max(24).regex(/^[a-zA-Z0-9_.]+$/),
    displayName: z.string().trim().min(1).max(60),
    password: z.string().min(10).max(200)
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Use a 3–24 character username, a display name, and a password of at least 10 characters." });
  const { username, displayName, password } = parsed.data;
  const id = newId();
  try {
    db.prepare("INSERT INTO users (id,username,display_name,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)")
      .run(id, username.toLowerCase(), displayName, hashPassword(password), now(), now());
    createSession(id, res);
    return res.status(201).json({ user: userFromRequest(id) });
  } catch (error) {
    const message = error instanceof Error && error.message.includes("UNIQUE") ? "That username is already taken." : "Could not create your account.";
    return res.status(409).json({ error: message });
  }
});

router.post("/auth/login", (req, res) => {
  const parsed = z.object({ username: z.string().trim().min(1), password: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter your username and password." });
  const user = db.prepare("SELECT id,password_hash FROM users WHERE username=? COLLATE NOCASE")
    .get(parsed.data.username) as { id: string; password_hash: string } | undefined;
  if (!user || !verifyPassword(parsed.data.password, user.password_hash)) return res.status(401).json({ error: "Those sign-in details did not match." });
  createSession(user.id, res);
  return res.json({ user: userFromRequest(user.id) });
});

router.post("/auth/logout", (req, res) => {
  logout(req);
  clearSessionCookie(res);
  res.json({ ok: true });
});

router.use(requireAuth);

router.get("/auth/me", (req, res) => res.json({ user: userFromRequest(authenticatedId(req)) }));

router.get("/feed", (req, res) => {
  const userId=authenticatedId(req);
  const limit=Math.min(60,Math.max(1,Number(req.query.limit)||40));
  const tab=boundedText(req.query.tab,24),worldId=boundedText(req.query.worldId,80);
  let filter="((p.visibility='public' OR p.owner_id=? OR (p.visibility='followers' AND EXISTS(SELECT 1 FROM follows vf WHERE vf.follower_id=? AND vf.following_id=p.owner_id))) AND (p.world_id IS NULL OR EXISTS(SELECT 1 FROM worlds own WHERE own.id=p.world_id AND own.owner_id=?) OR EXISTS(SELECT 1 FROM world_members wm WHERE wm.world_id=p.world_id AND wm.user_id=? AND wm.status='active')))";
  const params:Array<string|number>=[userId,userId,userId,userId];
  let order="p.created_at DESC";
  if(tab==="Following"){filter+=" AND (p.owner_id=? OR EXISTS(SELECT 1 FROM follows f WHERE f.follower_id=? AND f.following_id=p.owner_id))";params.push(userId,userId);}
  else if(tab==="World"){
    filter+=worldId?" AND p.world_id=?":" AND p.world_id IS NOT NULL";
    if(worldId){if(!isWorldMember(worldId,userId))return res.status(404).json({error:"World not found."});params.push(worldId);}
  } else if(tab==="Trending") order="likeCount DESC,p.created_at DESC";
  const rows=db.prepare(`
    SELECT p.id,p.owner_id AS ownerId,p.world_id AS worldId,p.content,p.visibility,p.created_at AS createdAt,p.hacked AS hacked,p.media_url AS mediaUrl,p.image_prompt AS imagePrompt,p.media_kind AS mediaKind,p.media_url AS mediaUrl,p.image_prompt AS imagePrompt,p.media_kind AS mediaKind,
      CASE WHEN p.actor_type='character' THEN ch.username ELSE COALESCE(wp.username,u.username) END AS username,
      CASE WHEN p.actor_type='character' THEN ch.name ELSE COALESCE(wp.display_name,u.display_name) END AS displayName,
      CASE WHEN p.actor_type='character' THEN ch.avatar_url ELSE COALESCE(wp.avatar_url,u.avatar_url) END AS avatarUrl,
      p.actor_type AS actorType,p.actor_id AS actorId,p.hacked AS hacked,p.media_url AS mediaUrl,p.image_prompt AS imagePrompt,p.media_kind AS mediaKind,
      (SELECT COUNT(*) FROM post_likes l WHERE l.post_id=p.id)+(SELECT COUNT(*) FROM character_likes cl WHERE cl.post_id=p.id) AS likeCount,
      (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id) AS commentCount,
      EXISTS(SELECT 1 FROM post_likes l WHERE l.post_id=p.id AND l.user_id=?) AS liked,
      EXISTS(SELECT 1 FROM saved_posts s WHERE s.post_id=p.id AND s.user_id=?) AS saved
    FROM posts p JOIN users u ON u.id=p.owner_id LEFT JOIN world_profiles wp ON wp.world_id=p.world_id AND wp.user_id=p.owner_id LEFT JOIN characters ch ON p.actor_type='character' AND ch.id=p.actor_id
    WHERE ${filter} ORDER BY ${order} LIMIT ?`).all(userId,userId,...params,limit);
  res.json({posts:rows});
});


router.get("/posts/:id", (req, res) => {
  const userId = authenticatedId(req);
  const postItem = db.prepare(`
    SELECT p.id,p.owner_id AS ownerId,p.world_id AS worldId,p.content,p.visibility,p.created_at AS createdAt,p.hacked AS hacked,p.media_url AS mediaUrl,p.image_prompt AS imagePrompt,p.media_kind AS mediaKind,
      CASE WHEN p.actor_type='character' THEN ch.username ELSE COALESCE(wp.username,u.username) END AS username,
      CASE WHEN p.actor_type='character' THEN ch.name ELSE COALESCE(wp.display_name,u.display_name) END AS displayName,
      CASE WHEN p.actor_type='character' THEN ch.avatar_url ELSE COALESCE(wp.avatar_url,u.avatar_url) END AS avatarUrl,
      p.actor_type AS actorType,p.actor_id AS actorId,
      (SELECT COUNT(*) FROM post_likes l WHERE l.post_id=p.id)+(SELECT COUNT(*) FROM character_likes cl WHERE cl.post_id=p.id) AS likeCount,
      (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id) AS commentCount,
      EXISTS(SELECT 1 FROM post_likes l WHERE l.post_id=p.id AND l.user_id=?) AS liked,
      EXISTS(SELECT 1 FROM saved_posts s WHERE s.post_id=p.id AND s.user_id=?) AS saved
    FROM posts p JOIN users u ON u.id=p.owner_id
    LEFT JOIN world_profiles wp ON wp.world_id=p.world_id AND wp.user_id=p.owner_id
    LEFT JOIN characters ch ON p.actor_type='character' AND ch.id=p.actor_id
    WHERE p.id=?
  `).get(userId,userId,req.params.id) as (PostRecord & { ownerId:string;worldId:string|null;visibility:string }) | undefined;
  if (!postItem || !canReadPost(userId,postItem)) return res.status(404).json({error:"Post not found."});
  const comments = db.prepare(`
    SELECT c.id,c.parent_id AS parentId,c.content,c.created_at AS createdAt,
      CASE WHEN c.actor_type='character' THEN ch.username ELSE COALESCE(wp.username,u.username) END AS username,
      CASE WHEN c.actor_type='character' THEN ch.name ELSE COALESCE(wp.display_name,u.display_name) END AS displayName,
      CASE WHEN c.actor_type='character' THEN ch.avatar_url ELSE COALESCE(wp.avatar_url,u.avatar_url) END AS avatarUrl,
      c.actor_type AS actorType,c.actor_id AS actorId
    FROM comments c
    LEFT JOIN users u ON c.actor_type='user' AND u.id=c.owner_id
    LEFT JOIN posts p ON p.id=c.post_id
    LEFT JOIN world_profiles wp ON wp.world_id=p.world_id AND wp.user_id=c.owner_id
    LEFT JOIN characters ch ON c.actor_type='character' AND ch.id=c.actor_id
    WHERE c.post_id=? ORDER BY c.created_at ASC LIMIT 60
  `).all(req.params.id);
  const session=db.prepare("SELECT world_id AS worldId FROM user_world_sessions WHERE user_id=?").get(userId) as {worldId:string|null}|undefined;
  db.prepare("INSERT INTO post_views (post_id,viewer_type,viewer_id,viewed_at) VALUES(?,'user',?,?) ON CONFLICT(post_id,viewer_type,viewer_id) DO UPDATE SET viewed_at=excluded.viewed_at")
    .run(req.params.id,userId,now());
  if(session?.worldId){
    db.prepare("INSERT INTO profile_views (target_user_id,world_id,viewer_type,viewer_id,first_viewed_at,last_viewed_at) VALUES(?,?, 'user',?,?,?) ON CONFLICT(target_user_id,world_id,viewer_type,viewer_id) DO UPDATE SET last_viewed_at=excluded.last_viewed_at")
      .run(postItem.ownerId,session.worldId,userId,now(),now());
  }
  res.json({post:postItem,comments});
});

router.get("/posts/:id/likes",(req,res)=>{
  const userId=authenticatedId(req);
  const post=db.prepare("SELECT id,owner_id AS ownerId,world_id AS worldId,visibility FROM posts WHERE id=?").get(req.params.id) as {id:string;ownerId:string;worldId:string|null;visibility:string}|undefined;
  if(!post||!canReadPost(userId,post))return res.status(404).json({error:"Post not found."});
  const likes=db.prepare(`SELECT actorType,id,username,displayName,avatarUrl,role,createdAt FROM (
    SELECT 'user' AS actorType,u.id,u.username,u.display_name AS displayName,u.avatar_url AS avatarUrl,'user' AS role,l.created_at AS createdAt
    FROM post_likes l JOIN users u ON u.id=l.user_id WHERE l.post_id=?
    UNION ALL
    SELECT 'character' AS actorType,c.id,c.username,c.name AS displayName,c.avatar_url AS avatarUrl,wc.role AS role,l.created_at AS createdAt
    FROM character_likes l JOIN characters c ON c.id=l.character_id LEFT JOIN world_characters wc ON wc.world_id=? AND wc.character_id=c.id WHERE l.post_id=?
  ) ORDER BY CASE role WHEN 'main' THEN 0 WHEN 'guide' THEN 1 ELSE 2 END,createdAt DESC`)
    .all(req.params.id,post.worldId,req.params.id);
  res.json({likes});
});
router.get("/posts/:id/views",(req,res)=>{
  const userId=authenticatedId(req);
  const post=db.prepare("SELECT id,owner_id AS ownerId,world_id AS worldId,visibility FROM posts WHERE id=?").get(req.params.id) as {id:string;ownerId:string;worldId:string|null;visibility:string}|undefined;
  if(!post||post.ownerId!==userId||!canReadPost(userId,post))return res.status(404).json({error:"Post insights not found."});
  const views=db.prepare(`SELECT viewerType,id,username,displayName,avatarUrl,role,viewedAt FROM (
    SELECT 'user' AS viewerType,u.id,u.username,u.display_name AS displayName,u.avatar_url AS avatarUrl,'user' AS role,v.viewed_at AS viewedAt
    FROM post_views v JOIN users u ON v.viewer_type='user' AND u.id=v.viewer_id WHERE v.post_id=?
    UNION ALL
    SELECT 'character' AS viewerType,c.id,c.username,c.name AS displayName,c.avatar_url AS avatarUrl,wc.role AS role,v.viewed_at AS viewedAt
    FROM post_views v JOIN characters c ON v.viewer_type='character' AND c.id=v.viewer_id LEFT JOIN world_characters wc ON wc.world_id=? AND wc.character_id=c.id WHERE v.post_id=?
  ) ORDER BY CASE role WHEN 'main' THEN 0 WHEN 'guide' THEN 1 ELSE 2 END,viewedAt DESC`)
    .all(req.params.id,post.worldId,req.params.id);
  res.json({views});
});

router.post("/posts", (req, res) => {
  const userId = authenticatedId(req);
  const parsed = z.object({
    content: z.string().trim().max(400).optional().default(""),
    worldId: z.string().optional().nullable(),
    visibility: z.enum(["public", "followers", "private"]).default("public"),
    mediaKind:z.enum(["none","upload","prompt"]).default("none"),
    imagePrompt:z.string().trim().max(1200).optional()
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Post captions can contain up to 400 characters." });
  if(!parsed.data.content.trim()&&parsed.data.mediaKind==="none") return res.status(400).json({error:"Write a caption or attach an image before posting."});
  if(parsed.data.mediaKind==="prompt"&&!parsed.data.imagePrompt?.trim()) return res.status(400).json({error:"Add a description for the mock visual attachment."});
  if (parsed.data.worldId) {
    if(!isWorldMember(parsed.data.worldId,userId)) return res.status(404).json({error:"World not found."});
  }
  const id = newId();
  const stamp = now();
  db.prepare("INSERT INTO posts (id,owner_id,world_id,content,visibility,created_at,updated_at,media_kind,image_prompt) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(id, userId, parsed.data.worldId ?? null, parsed.data.content, parsed.data.visibility, stamp, stamp,
      parsed.data.mediaKind==="none"?null:parsed.data.mediaKind,parsed.data.mediaKind==="prompt"?parsed.data.imagePrompt?.trim()??null:null);
  recordEvent({ worldId: parsed.data.worldId, actorType: "user", actorId: userId, type: "post.created", entityId: id, visibility: parsed.data.visibility, deferProcessing:parsed.data.mediaKind==="upload" });
  res.status(201).json({ id, createdAt: stamp,mediaKind:parsed.data.mediaKind,imagePrompt:parsed.data.imagePrompt??null });
});

router.post("/posts/:id/like", (req, res) => {
  const userId = authenticatedId(req);
  const post = db.prepare("SELECT id,owner_id,world_id,visibility FROM posts WHERE id=?").get(req.params.id) as {id:string;owner_id:string;world_id:string|null;visibility:string}|undefined;
  if (!post || !canReadPost(userId,{ownerId:post.owner_id,worldId:post.world_id,visibility:post.visibility})) return res.status(404).json({ error: "Post not found." });
  const existing = db.prepare("SELECT 1 AS yes FROM post_likes WHERE post_id=? AND user_id=?").get(post.id, userId);
  if (existing) db.prepare("DELETE FROM post_likes WHERE post_id=? AND user_id=?").run(post.id, userId);
  else {
    db.prepare("INSERT INTO post_likes (post_id,user_id,created_at) VALUES(?,?,?)").run(post.id, userId, now());
    recordEvent({ worldId: post.world_id, actorType: "user", actorId: userId, type: "post.liked", entityId: post.id });
  }
  const count = (db.prepare("SELECT COUNT(*) AS count FROM post_likes WHERE post_id=?").get(post.id) as { count: number }).count;
  res.json({ liked: !existing, likeCount: count });
});

router.post("/posts/:id/save", (req, res) => {
  const userId = authenticatedId(req);
  const post = db.prepare("SELECT id,owner_id,world_id,visibility FROM posts WHERE id=?").get(req.params.id) as {id:string;owner_id:string;world_id:string|null;visibility:string}|undefined;
  if (!post || !canReadPost(userId,{ownerId:post.owner_id,worldId:post.world_id,visibility:post.visibility})) return res.status(404).json({ error: "Post not found." });
  const exists = db.prepare("SELECT 1 AS yes FROM saved_posts WHERE post_id=? AND user_id=?").get(req.params.id, userId);
  if (exists) db.prepare("DELETE FROM saved_posts WHERE post_id=? AND user_id=?").run(req.params.id, userId);
  else db.prepare("INSERT INTO saved_posts (post_id,user_id,created_at) VALUES(?,?,?)").run(req.params.id, userId, now());
  res.json({ saved: !exists });
});

router.get("/posts/:id/comments", (req, res) => {
  const userId = authenticatedId(req);
  const post = db.prepare("SELECT id,owner_id,world_id,visibility FROM posts WHERE id=?").get(req.params.id) as {id:string;owner_id:string;world_id:string|null;visibility:string}|undefined;
  if (!post || !canReadPost(userId,{ownerId:post.owner_id,worldId:post.world_id,visibility:post.visibility})) return res.status(404).json({ error: "Post not found." });
  const comments = db.prepare("SELECT c.id,c.parent_id AS parentId,c.content,c.created_at AS createdAt,CASE WHEN c.actor_type='character' THEN ch.username ELSE COALESCE(wp.username,u.username) END AS username,CASE WHEN c.actor_type='character' THEN ch.name ELSE COALESCE(wp.display_name,u.display_name) END AS displayName,CASE WHEN c.actor_type='character' THEN ch.avatar_url ELSE COALESCE(wp.avatar_url,u.avatar_url) END AS avatarUrl,c.actor_type AS actorType,c.actor_id AS actorId FROM comments c LEFT JOIN users u ON c.actor_type='user' AND u.id=c.owner_id LEFT JOIN posts p ON p.id=c.post_id LEFT JOIN world_profiles wp ON wp.world_id=p.world_id AND wp.user_id=c.owner_id LEFT JOIN characters ch ON c.actor_type='character' AND ch.id=c.actor_id WHERE c.post_id=? ORDER BY c.created_at ASC")
    .all(req.params.id);
  res.json({ comments });
});

router.post("/posts/:id/comments", (req, res) => {
  const userId = authenticatedId(req);
  const post = db.prepare("SELECT id,owner_id,world_id,visibility FROM posts WHERE id=?").get(req.params.id) as {id:string;owner_id:string;world_id:string|null;visibility:string}|undefined;
  if (!post || !canReadPost(userId,{ownerId:post.owner_id,worldId:post.world_id,visibility:post.visibility})) return res.status(404).json({ error: "Post not found." });
  const parsed = z.object({ content: z.string().trim().min(1).max(1000), parentId: z.string().optional().nullable() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Comments must contain 1–1,000 characters." });
  if (parsed.data.parentId) {
    const parent = db.prepare("SELECT id FROM comments WHERE id=? AND post_id=?").get(parsed.data.parentId, post.id);
    if (!parent) return res.status(400).json({ error: "Reply target is not part of this post." });
  }
  const id = newId();
  db.prepare("INSERT INTO comments (id,post_id,owner_id,parent_id,content,created_at,actor_type,actor_id) VALUES(?,?,?,?,?,?,'user',?)")
    .run(id,post.id,userId,parsed.data.parentId??null,parsed.data.content,now(),userId);
  recordEvent({worldId:post.world_id,actorType:"user",actorId:userId,type:"comment.created",entityId:id});
  res.status(201).json({ id });
});

router.get("/stories/:id/analytics",(req,res)=>{
  const userId=authenticatedId(req);
  const story=db.prepare("SELECT id,owner_id AS ownerId,world_id AS worldId FROM stories WHERE id=?").get(req.params.id) as {id:string;ownerId:string;worldId:string|null}|undefined;
  if(!story||story.ownerId!==userId)return res.status(404).json({error:"Story analytics not found."});
  const views=db.prepare(`SELECT viewerType,id,username,displayName,avatarUrl,role,viewedAt FROM (
    SELECT 'user' AS viewerType,u.id,u.username,u.display_name AS displayName,u.avatar_url AS avatarUrl,'user' AS role,v.viewed_at AS viewedAt
    FROM story_views v JOIN users u ON v.viewer_type='user' AND u.id=v.viewer_id WHERE v.story_id=?
    UNION ALL
    SELECT 'character' AS viewerType,ch.id,ch.username,ch.name AS displayName,ch.avatar_url AS avatarUrl,wc.role AS role,v.viewed_at AS viewedAt
    FROM story_views v JOIN characters ch ON v.viewer_type='character' AND ch.id=v.viewer_id
    LEFT JOIN world_characters wc ON wc.world_id=? AND wc.character_id=ch.id WHERE v.story_id=?
  ) ORDER BY CASE role WHEN 'main' THEN 0 WHEN 'guide' THEN 1 ELSE 2 END,viewedAt DESC`)
    .all(story.id,story.worldId,story.id);
  const reactions=db.prepare(`SELECT r.actor_type AS actorType,r.reaction,COALESCE(u.username,ch.username) AS username,
    COALESCE(u.display_name,ch.name) AS displayName,r.created_at AS createdAt
    FROM story_reactions r LEFT JOIN users u ON r.actor_type='user' AND u.id=r.actor_id
    LEFT JOIN characters ch ON r.actor_type='character' AND ch.id=r.actor_id
    WHERE r.story_id=? ORDER BY r.created_at DESC`).all(story.id);
  res.json({views,reactions});
});

router.get("/stories", (req, res) => {
  const userId = authenticatedId(req);
  const storyRows = db.prepare("SELECT s.id,s.owner_id AS ownerId,s.world_id AS worldId,s.content,s.background,s.created_at AS createdAt,s.expires_at AS expiresAt,COALESCE(wp.username,u.username) AS username,COALESCE(wp.display_name,u.display_name) AS displayName,COALESCE(wp.avatar_url,u.avatar_url) AS avatarUrl,(SELECT sr.reaction FROM story_reactions sr WHERE sr.story_id=s.id AND sr.actor_type='user' AND sr.actor_id=? LIMIT 1) AS myReaction FROM stories s JOIN users u ON u.id=s.owner_id LEFT JOIN world_profiles wp ON wp.world_id=s.world_id AND wp.user_id=s.owner_id WHERE s.expires_at>? AND (s.audience='public' OR s.owner_id=? OR (s.audience='followers' AND EXISTS(SELECT 1 FROM follows f WHERE f.follower_id=? AND f.following_id=s.owner_id))) AND (s.world_id IS NULL OR EXISTS(SELECT 1 FROM worlds w WHERE w.id=s.world_id AND w.owner_id=?) OR EXISTS(SELECT 1 FROM world_members wm WHERE wm.world_id=s.world_id AND wm.user_id=? AND wm.status='active')) ORDER BY s.created_at DESC")
    .all(userId,now(),userId,userId,userId,userId) as Array<{id:string;ownerId:string;worldId:string|null;content:string;background:string;createdAt:string;expiresAt:string;username:string;displayName:string;avatarUrl:string|null;myReaction:string|null}>;
  const stories=storyRows.map(story=>{
    const replyTargets=story.worldId
      ? db.prepare("SELECT c.id,c.name,c.username FROM characters c JOIN world_characters wc ON wc.character_id=c.id WHERE wc.world_id=? ORDER BY CASE wc.role WHEN 'main' THEN 0 WHEN 'guide' THEN 1 ELSE 2 END,c.name").all(story.worldId)
      : db.prepare("SELECT id,name,username FROM characters WHERE owner_id=? ORDER BY name").all(userId);
    return {...story,replyTargets};
  });
  res.json({ stories });
});

router.post("/stories", (req, res) => {
  const userId = authenticatedId(req);
  const parsed = z.object({ content: z.string().trim().min(1).max(500), background: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), audience: z.enum(["public", "followers", "private"]).default("public"),worldId:z.string().optional().nullable() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Stories must contain 1–500 characters." });
  if(parsed.data.worldId&&!isWorldMember(parsed.data.worldId,userId)) return res.status(404).json({error:"World not found."});
  const id=newId(),stamp=now(),expiry=new Date(Date.now()+86400000).toISOString();
  db.prepare("INSERT INTO stories (id,owner_id,world_id,content,background,audience,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(id,userId,parsed.data.worldId??null,parsed.data.content,parsed.data.background??"#1877F2",parsed.data.audience,expiry,stamp);
  recordEvent({worldId:parsed.data.worldId,actorType:"user",actorId:userId,type:"story.published",entityId:id,visibility:parsed.data.audience});
  res.status(201).json({ id, expiresAt: expiry });
});

router.post("/stories/:id/view",(req,res)=>{
  const userId=authenticatedId(req);
  const story=db.prepare("SELECT id,owner_id AS ownerId,world_id AS worldId,audience,expires_at AS expiresAt FROM stories WHERE id=?").get(req.params.id) as {id:string;ownerId:string;worldId:string|null;audience:string;expiresAt:string}|undefined;
  if(!story||story.expiresAt<=now()) return res.status(404).json({error:"Story not found."});
  if(story.audience==="private"&&story.ownerId!==userId) return res.status(404).json({error:"Story not found."});
  if(story.audience==="followers"&&story.ownerId!==userId&&!db.prepare("SELECT 1 FROM follows WHERE follower_id=? AND following_id=?").get(userId,story.ownerId)) return res.status(404).json({error:"Story not found."});
  if(story.worldId&&!isWorldMember(story.worldId,userId)) return res.status(404).json({error:"Story not found."});
  db.prepare("INSERT OR IGNORE INTO story_views (story_id,viewer_type,viewer_id,viewed_at) VALUES(?,'user',?,?)").run(story.id,userId,now());
  res.json({viewed:true});
});
router.post("/stories/:id/react",(req,res)=>{
  const userId=authenticatedId(req);
  const parsed=z.object({reaction:z.enum(["like","love","laugh","wow"])}).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Choose a supported reaction."});
  const story=db.prepare("SELECT id,owner_id AS ownerId,world_id AS worldId,audience,expires_at AS expiresAt FROM stories WHERE id=?").get(req.params.id) as {id:string;ownerId:string;worldId:string|null;audience:string;expiresAt:string}|undefined;
  if(!story||story.expiresAt<=now()||(story.audience==="private"&&story.ownerId!==userId)||(story.audience==="followers"&&story.ownerId!==userId&&!db.prepare("SELECT 1 FROM follows WHERE follower_id=? AND following_id=?").get(userId,story.ownerId))||(story.worldId&&!isWorldMember(story.worldId,userId))) return res.status(404).json({error:"Story not found."});
  const existing=db.prepare("SELECT reaction FROM story_reactions WHERE story_id=? AND actor_type='user' AND actor_id=?").get(story.id,userId) as {reaction:string}|undefined;
  const reacted=existing?.reaction!==parsed.data.reaction;
  if(!reacted) {
    db.prepare("DELETE FROM story_reactions WHERE story_id=? AND actor_type='user' AND actor_id=?").run(story.id,userId);
  } else {
    db.prepare("INSERT OR REPLACE INTO story_reactions (story_id,actor_type,actor_id,reaction,created_at) VALUES(?,'user',?,?,?)").run(story.id,userId,parsed.data.reaction,now());
    if(story.ownerId!==userId) db.prepare("INSERT INTO notifications (id,user_id,actor_type,actor_id,kind,entity_id,message,world_id,created_at) VALUES(?,?,'user',?,'story_reaction',?,?,?,?)")
      .run(newId(),story.ownerId,userId,story.id,"Someone reacted to your story.",story.worldId,now());
  }
  res.json({reacted,reaction:reacted?parsed.data.reaction:null});
});

router.post("/stories/:id/reply",(req,res)=>{
  const userId=authenticatedId(req);
  const parsed=z.object({content:z.string().trim().min(1).max(1000),characterId:z.string().min(1).max(80)}).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Choose a character and write a reply of up to 1,000 characters."});
  const story=db.prepare("SELECT id,owner_id AS ownerId,world_id AS worldId,audience,expires_at AS expiresAt FROM stories WHERE id=?").get(req.params.id) as {id:string;ownerId:string;worldId:string|null;audience:string;expiresAt:string}|undefined;
  if(!story||story.expiresAt<=now()||(story.audience==="private"&&story.ownerId!==userId)||(story.audience==="followers"&&story.ownerId!==userId&&!db.prepare("SELECT 1 FROM follows WHERE follower_id=? AND following_id=?").get(userId,story.ownerId))||(story.worldId&&!isWorldMember(story.worldId,userId))) return res.status(404).json({error:"Story not found."});
  const target=story.worldId
    ? db.prepare("SELECT c.id,c.name,c.username FROM characters c JOIN world_characters wc ON wc.character_id=c.id WHERE wc.world_id=? AND c.id=?").get(story.worldId,parsed.data.characterId) as {id:string;name:string;username:string}|undefined
    : db.prepare("SELECT id,name,username FROM characters WHERE id=? AND owner_id=?").get(parsed.data.characterId,userId) as {id:string;name:string;username:string}|undefined;
  if(!target) return res.status(404).json({error:"That character is not available to reply to this story."});
  const existing=db.prepare(`SELECT c.id FROM conversations c
    JOIN conversation_members me ON me.conversation_id=c.id AND me.actor_type='user' AND me.actor_id=?
    JOIN conversation_members ch ON ch.conversation_id=c.id AND ch.actor_type='character' AND ch.actor_id=?
    WHERE c.kind='direct' AND c.world_id IS ? LIMIT 1`)
    .get(userId,target.id,story.worldId) as {id:string}|undefined;
  const conversationId=existing?.id??newId();
  const messageId=newId(),stamp=now();
  db.transaction(()=>{
    if(!existing){
      db.prepare("INSERT INTO conversations (id,world_id,title,kind,created_at,updated_at) VALUES(?,?,?,'direct',?,?)")
        .run(conversationId,story.worldId,"Reply to @"+target.username,stamp,stamp);
      db.prepare("INSERT INTO conversation_members (conversation_id,actor_type,actor_id,joined_at) VALUES(?,'user',?,?)")
        .run(conversationId,userId,stamp);
      db.prepare("INSERT INTO conversation_members (conversation_id,actor_type,actor_id,joined_at) VALUES(?,'character',?,?)")
        .run(conversationId,target.id,stamp);
    }
    db.prepare("INSERT INTO messages (id,conversation_id,sender_type,sender_id,content,shared_type,shared_id,created_at) VALUES(?,?,'user',?,?,'story',?,?)")
      .run(messageId,conversationId,userId,parsed.data.content,story.id,stamp);
    db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(stamp,conversationId);
  })();
  enqueueCharacterReply(conversationId,userId);
  res.status(201).json({conversationId,messageId,character:{id:target.id,name:target.name,username:target.username}});
});

router.get("/stories/:id/analytics",(req,res)=>{
  const userId=authenticatedId(req);
  const story=db.prepare("SELECT id,owner_id AS ownerId,world_id AS worldId FROM stories WHERE id=?").get(req.params.id) as {id:string;ownerId:string;worldId:string|null}|undefined;
  if(!story||story.ownerId!==userId)return res.status(404).json({error:"Story analytics not found."});
  const views=db.prepare(`SELECT viewerType,id,username,displayName,avatarUrl,role,viewedAt FROM (
    SELECT 'user' AS viewerType,u.id,u.username,u.display_name AS displayName,u.avatar_url AS avatarUrl,'user' AS role,v.viewed_at AS viewedAt
    FROM story_views v JOIN users u ON v.viewer_type='user' AND u.id=v.viewer_id WHERE v.story_id=?
    UNION ALL
    SELECT 'character' AS viewerType,ch.id,ch.username,ch.name AS displayName,ch.avatar_url AS avatarUrl,wc.role AS role,v.viewed_at AS viewedAt
    FROM story_views v JOIN characters ch ON v.viewer_type='character' AND ch.id=v.viewer_id LEFT JOIN world_characters wc ON wc.world_id=? AND wc.character_id=ch.id WHERE v.story_id=?
  ) ORDER BY CASE role WHEN 'main' THEN 0 WHEN 'guide' THEN 1 ELSE 2 END,viewedAt DESC`)
    .all(story.id,story.worldId,story.id);
  const reactions=db.prepare(`SELECT r.actor_type AS actorType,r.reaction,COALESCE(u.username,ch.username) AS username,
    COALESCE(u.display_name,ch.name) AS displayName,r.created_at AS createdAt
    FROM story_reactions r LEFT JOIN users u ON r.actor_type='user' AND u.id=r.actor_id
    LEFT JOIN characters ch ON r.actor_type='character' AND ch.id=r.actor_id
    WHERE r.story_id=? ORDER BY r.created_at DESC`).all(story.id);
  res.json({views,reactions});
});

router.get("/world-profiles", (req,res) => {
  const userId=authenticatedId(req);
  const profiles=db.prepare(`
    SELECT p.world_id AS worldId,w.name AS worldName,p.username,p.display_name AS displayName,p.age,p.bio,
      p.avatar_url AS avatarUrl,p.updated_at AS updatedAt
    FROM world_profiles p JOIN worlds w ON w.id=p.world_id
    WHERE p.user_id=? ORDER BY p.updated_at DESC,w.name COLLATE NOCASE
  `).all(userId);
  res.json({profiles});
});

router.get("/worlds/:id/profile", (req,res) => {
  const userId=authenticatedId(req);
  if(!isWorldMember(req.params.id,userId)) return res.status(404).json({error:"World not found."});
  res.json({profile:getWorldProfile(req.params.id,userId)});
});

router.patch("/worlds/:id/profile", (req,res) => {
  const userId=authenticatedId(req);
  if(!isWorldMember(req.params.id,userId)) return res.status(404).json({error:"World not found."});
  const parsed=z.object({
    username:z.string().trim().min(3).max(24).regex(/^[a-zA-Z0-9_.]+$/),
    displayName:z.string().trim().min(1).max(60),
    age:z.number().int().min(13).max(120),
    bio:z.string().max(160).optional(),
    avatarUrl:z.string().url().max(1000).optional().nullable()
  }).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Use a 3–24 character username, a name, and a bio up to 160 characters."});
  try {
    getWorldProfile(req.params.id,userId);
    db.prepare("UPDATE world_profiles SET username=?,display_name=?,age=?,bio=?,avatar_url=?,updated_at=? WHERE world_id=? AND user_id=?")
      .run(parsed.data.username.toLowerCase(),parsed.data.displayName,parsed.data.age,parsed.data.bio??"",parsed.data.avatarUrl??null,now(),req.params.id,userId);
    return res.json({profile:getWorldProfile(req.params.id,userId)});
  } catch(error) {
    if(error instanceof Error && error.message.includes("UNIQUE")) return res.status(409).json({error:"That username is already used in this world."});
    throw error;
  }
});

router.get("/worlds", (req, res) => {
  const userId=authenticatedId(req);
  const rows = db.prepare('SELECT w.id,w.name,w.description,w.day_number AS dayNumber,w."current_date" AS currentDate,w."current_time" AS currentTime,w.paused,w.created_at AS createdAt,(SELECT COUNT(*) FROM world_characters wc WHERE wc.world_id=w.id) AS characterCount FROM worlds w WHERE w.owner_id=? OR EXISTS(SELECT 1 FROM world_members wm WHERE wm.world_id=w.id AND wm.user_id=? AND wm.status=\'active\') ORDER BY w.updated_at DESC')
    .all(userId,userId);
  res.json({ worlds: rows });
});

router.post("/worlds", (req, res) => {
  const userId = authenticatedId(req);
  const parsed = z.object({
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().min(10).max(5000),
    setting: z.string().max(160).optional(),
    genre: z.string().max(100).optional(),
    timePeriod: z.string().max(100).optional(),
    selectedCharacterIds: z.array(z.string().min(1)).max(40).optional(),
    requestedCharacterNames: z.array(z.string().trim().min(1).max(80)).max(12).optional(),
    playerPersona: z.object({
      name: z.string().max(80).optional(),
      age: z.number().int().min(13).max(120).optional(),
      personality: z.string().max(500).optional(),
      interests: z.array(z.string().max(80)).max(12).optional()
    }).optional(),
    profile: z.object({
      username: z.string().trim().min(3).max(24).regex(/^[a-zA-Z0-9_.]+$/),
      displayName: z.string().trim().min(1).max(60),
      age: z.number().int().min(13).max(120),
      bio: z.string().max(160).optional(),
      avatarUrl: z.string().url().max(1000).optional().nullable()
    })
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Add a world name and a scenario with at least 10 characters." });
  const id = newId();
  const stamp = now();
  const scenario = {
    setting: parsed.data.setting ?? "", genre: parsed.data.genre ?? "",
    timePeriod: parsed.data.timePeriod ?? "", playerPersona: parsed.data.playerPersona ?? {},
    selectedCharacterIds: parsed.data.selectedCharacterIds ?? [], requestedCharacterNames: parsed.data.requestedCharacterNames ?? [],
    rules: [], socialNorms: [], startingSituation: parsed.data.description
  };
  db.prepare('INSERT INTO worlds (id,owner_id,name,description,scenario_json,"current_date","current_time",day_number,paused,time_scale,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, userId, parsed.data.name, parsed.data.description, JSON.stringify(scenario), stamp.slice(0, 10), stamp.slice(11, 16), 1, 0, 1, stamp, stamp);
  db.prepare("INSERT INTO world_members (world_id,user_id,role,status,joined_at) VALUES(?,?,'owner','active',?)").run(id,userId,stamp);
  const worldProfile = parsed.data.profile;
  db.prepare("INSERT INTO world_profiles (world_id,user_id,username,display_name,age,bio,avatar_url,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(id,userId,worldProfile.username.toLowerCase(),worldProfile.displayName,worldProfile.age,worldProfile.bio??"",worldProfile.avatarUrl??null,stamp,stamp);
  db.prepare("INSERT INTO world_settings (world_id,settings_json,updated_at) VALUES(?,?,?)").run(id,JSON.stringify({autonomyEnabled:true,socialFrequency:"balanced",proactiveDMs:true,groupChatsEnabled:true,clockEnabled:true,realMinutesPerGameHour:60}),stamp);
  const job = createGenerationJob(userId, id);
  res.status(201).json({ worldId: id, generation: job, profile: getWorldProfile(id,userId) });
});

router.get("/worlds/:id", (req, res) => {
  const userId = authenticatedId(req);
  if(!isWorldMember(req.params.id,userId)) return res.status(404).json({error:"World not found."});
  const world = db.prepare('SELECT id,name,owner_id AS ownerId,description,scenario_json AS scenario,day_number AS dayNumber,"current_date" AS currentDate,"current_time" AS currentTime,paused,time_scale AS timeScale,created_at AS createdAt FROM worlds WHERE id=?')
    .get(req.params.id) as Record<string, unknown> | undefined;
  if (!world) return res.status(404).json({ error: "World not found." });
  const characters = db.prepare("SELECT c.id,c.name,c.username,c.bio,c.avatar_url AS avatarUrl,c.personality_json AS personality,c.social_links_json AS socialLinks,wc.role FROM characters c JOIN world_characters wc ON wc.character_id=c.id WHERE wc.world_id=? ORDER BY CASE wc.role WHEN 'main' THEN 0 WHEN 'guide' THEN 1 ELSE 2 END,c.name")
    .all(req.params.id) as Array<{id:string;name:string;username:string;bio:string;avatarUrl:string|null;personality:string;socialLinks:string;role:string}>;
  res.json({ world: { ...world, scenario: JSON.parse(String(world.scenario)) }, characters:characters.map(item=>({...item,personality:JSON.parse(item.personality||"{}"),socialLinks:JSON.parse(item.socialLinks||"{}")})) });
});

router.post("/worlds/:id/generate", (req, res) => {
  const userId = authenticatedId(req);
  const world = db.prepare("SELECT id FROM worlds WHERE id=? AND owner_id=?").get(req.params.id, userId);
  if (!world) return res.status(404).json({ error: "World not found." });
  const latest = db.prepare("SELECT id,status FROM generation_jobs WHERE world_id=? ORDER BY created_at DESC LIMIT 1").get(req.params.id) as { id: string; status: string } | undefined;
  if (latest && ["queued", "running"].includes(latest.status)) return res.status(409).json({ error: "This world already has a generation job in progress.", jobId: latest.id });
  const job = createGenerationJob(userId, req.params.id);
  res.status(202).json({ generation: job });
});

router.get("/generation/latest", (req, res) => {
  const userId = authenticatedId(req);
  const row = db.prepare("SELECT j.id,j.world_id AS worldId,w.name AS worldName FROM generation_jobs j JOIN worlds w ON w.id=j.world_id WHERE j.owner_id=? ORDER BY j.created_at DESC LIMIT 1")
    .get(userId) as { id: string; worldId: string; worldName: string } | undefined;
  if (!row) return res.json({ job: null, worldName: null });
  res.json({ job: getGenerationJob(row.id), worldName: row.worldName });
});

router.get("/generation/:jobId", (req, res) => {
  const userId = authenticatedId(req);
  const job = getGenerationJob(req.params.jobId);
  if (!job) return res.status(404).json({ error: "Generation job not found." });
  const owner = db.prepare("SELECT 1 AS yes FROM generation_jobs WHERE id=? AND owner_id=?").get(req.params.jobId, userId);
  if (!owner) return res.status(404).json({ error: "Generation job not found." });
  res.json({ job });
});

router.post("/generation/:jobId/retry", (req, res) => {
  const job = retryGenerationJob(req.params.jobId, authenticatedId(req));
  if (!job) return res.status(409).json({ error: "This job cannot be retried in its current state." });
  res.json({ job });
});

router.get("/generation/:jobId/events", (req, res) => {
  const userId = authenticatedId(req);
  const owner = db.prepare("SELECT 1 AS yes FROM generation_jobs WHERE id=? AND owner_id=?").get(req.params.jobId, userId);
  if (!owner) return res.status(404).end();
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  let cursor = Number(req.get("Last-Event-ID") ?? req.query.after ?? 0) || 0;
  const send = () => {
    const events = streamEvents(req.params.jobId, cursor);
    for (const event of events) {
      cursor = event.seq;
      res.write("id: " + event.seq + "\n");
      res.write("data: " + event.event + "\n\n");
    }
    if (!events.length) res.write(": keep-alive\n\n");
  };
  send();
  const timer = setInterval(send, 1200);
  req.on("close", () => clearInterval(timer));
});

router.get("/characters", (req, res) => {
  const userId = authenticatedId(req);
  const characters = db.prepare("SELECT c.id,c.name,c.username,c.bio,c.avatar_url AS avatarUrl,c.kind,c.personality_json AS personality,c.social_links_json AS socialLinks,c.created_at AS createdAt,(SELECT COUNT(*) FROM world_characters wc WHERE wc.character_id=c.id) AS worldCount FROM characters c WHERE c.owner_id=? ORDER BY c.created_at DESC")
    .all(userId) as Array<{
      id: string; name: string; username: string; bio: string; avatarUrl: string | null;
      kind: string; personality: string; socialLinks:string; createdAt: string; worldCount: number;
    }>;
  res.json({ characters: characters.map(item => ({ ...item, personality: JSON.parse(item.personality) as unknown, socialLinks:JSON.parse(item.socialLinks||"{}") as unknown })) });
});

router.post("/characters", (req, res) => {
  const userId = authenticatedId(req);
  const parsed = z.object({
    name: z.string().trim().min(1).max(80),
    username: z.string().trim().min(2).max(30).regex(/^[a-zA-Z0-9_.]+$/),
    bio: z.string().max(280).default(""),
    personality: z.string().max(1800).default(""),
    socialLinks:z.object({instagram:z.string().url().max(500).refine(value=>["instagram.com","www.instagram.com"].includes(new URL(value).hostname.toLowerCase()),"Use a public Instagram profile URL.").optional().or(z.literal("")),tiktok:z.string().url().max(500).refine(value=>["tiktok.com","www.tiktok.com","m.tiktok.com"].includes(new URL(value).hostname.toLowerCase()),"Use a public TikTok profile URL.").optional().or(z.literal(""))}).optional().default({}),
    avatarUrl: z.string().url().max(1000).optional()
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Check the character name, username and profile details." });
  const id = newId();
  const stamp = now();
  const socialLinks=Object.fromEntries(Object.entries(parsed.data.socialLinks??{}).filter(([,url])=>typeof url==="string"&&url.trim()));
  db.prepare("INSERT INTO characters (id,owner_id,name,username,bio,avatar_url,kind,personality_json,social_links_json,created_at,updated_at) VALUES(?,?,?,?,?,?,'original',?,?,?,?)")
    .run(id, userId, parsed.data.name, parsed.data.username, parsed.data.bio, parsed.data.avatarUrl ?? null, JSON.stringify({ description: parsed.data.personality, traits: [] }), JSON.stringify(socialLinks),stamp, stamp);
  void researchCharacterLinks(userId,socialLinks as Record<string,string>);
  res.status(201).json({ id,socialLinks });
});

router.post("/worlds/:worldId/characters", (req, res) => {
  const userId = authenticatedId(req);
  const characterId = z.string().safeParse(req.body?.characterId);
  if (!characterId.success) return res.status(400).json({ error: "Choose a character." });
  const world = db.prepare("SELECT id FROM worlds WHERE id=? AND owner_id=?").get(req.params.worldId, userId);
  const character = db.prepare("SELECT id FROM characters WHERE id=? AND owner_id=?").get(characterId.data, userId);
  if (!world || !character) return res.status(404).json({ error: "World or character not found." });
  const stamp=now();
  db.prepare("INSERT OR IGNORE INTO world_characters (world_id,character_id,role,local_context_json,joined_at) VALUES(?,?,'main','{}',?)")
    .run(req.params.worldId, characterId.data, stamp);
  ensureCharacterSoul(req.params.worldId,characterId.data,userId);
  db.prepare("INSERT INTO profile_views (target_user_id,world_id,viewer_type,viewer_id,first_viewed_at,last_viewed_at) VALUES(?,?,'character',?,?,?) ON CONFLICT(target_user_id,world_id,viewer_type,viewer_id) DO UPDATE SET last_viewed_at=excluded.last_viewed_at")
    .run(userId,req.params.worldId,characterId.data,stamp,stamp);
  res.json({ added: true });
});

router.get("/conversations", (req, res) => {
  const userId = authenticatedId(req);
  const rows = db.prepare("SELECT c.id,c.title,c.kind,c.updated_at AS updatedAt,(SELECT content FROM messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS lastMessage,(SELECT created_at FROM messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS lastMessageAt FROM conversations c JOIN conversation_members cm ON cm.conversation_id=c.id WHERE cm.actor_type='user' AND cm.actor_id=? ORDER BY COALESCE(lastMessageAt,c.updated_at) DESC")
    .all(userId);
  res.json({ conversations: rows });
});

router.post("/conversations", (req, res) => {
  const userId = authenticatedId(req);
  const parsed = z.object({ recipientUserId: z.string().optional(), characterId: z.string().optional(), worldId: z.string().optional(), title: z.string().max(80).optional() }).refine(v => Boolean(v.recipientUserId || v.characterId)).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose a person or character to message." });
  const recipientType = parsed.data.characterId ? "character" : "user";
  const recipientId = parsed.data.characterId ?? parsed.data.recipientUserId!;
  if (recipientId === userId) return res.status(400).json({ error: "You cannot start a conversation with yourself." });
  if (recipientType === "user" && !db.prepare("SELECT id FROM users WHERE id=?").get(recipientId)) return res.status(404).json({ error: "Account not found." });
  if(recipientType==="character"){
    const character=db.prepare("SELECT id,owner_id AS ownerId FROM characters WHERE id=?").get(recipientId) as {id:string;ownerId:string}|undefined;
    if(!character || (character.ownerId!==userId && (!parsed.data.worldId || !isWorldMember(parsed.data.worldId,userId) || !db.prepare("SELECT 1 FROM world_characters WHERE world_id=? AND character_id=?").get(parsed.data.worldId,recipientId)))) return res.status(404).json({error:"Character not found."});
  }
  if (parsed.data.worldId && !db.prepare("SELECT id FROM worlds WHERE id=? AND owner_id=?").get(parsed.data.worldId, userId)) return res.status(404).json({ error: "World not found." });
  if(recipientType==="character"&&parsed.data.worldId){
    promoteCharacter(parsed.data.worldId,recipientId,userId,"was contacted directly by the user and became part of an ongoing DM storyline");
    ensureCharacterSoul(parsed.data.worldId,recipientId,userId);
    const viewedAt=now();
    db.prepare("INSERT INTO profile_views (target_user_id,world_id,viewer_type,viewer_id,first_viewed_at,last_viewed_at) VALUES(?,?,'character',?,?,?) ON CONFLICT(target_user_id,world_id,viewer_type,viewer_id) DO UPDATE SET last_viewed_at=excluded.last_viewed_at")
      .run(userId,parsed.data.worldId,recipientId,viewedAt,viewedAt);
  }
  const existing=db.prepare(`SELECT c.id FROM conversations c
    JOIN conversation_members me ON me.conversation_id=c.id AND me.actor_type='user' AND me.actor_id=?
    JOIN conversation_members recipient ON recipient.conversation_id=c.id AND recipient.actor_type=? AND recipient.actor_id=?
    WHERE c.kind='direct' AND c.world_id IS ? LIMIT 1`)
    .get(userId,recipientType,recipientId,parsed.data.worldId??null) as {id:string}|undefined;
  if(existing) return res.json({id:existing.id,existing:true});
  const id = newId();
  const stamp = now();
  db.transaction(() => {
    db.prepare("INSERT INTO conversations (id,world_id,title,kind,created_at,updated_at) VALUES(?,?,?,?,?,?)")
      .run(id, parsed.data.worldId ?? null, parsed.data.title ?? "", "direct", stamp, stamp);
    db.prepare("INSERT INTO conversation_members (conversation_id,actor_type,actor_id,joined_at) VALUES(?,?,?,?)").run(id, "user", userId, stamp);
    db.prepare("INSERT INTO conversation_members (conversation_id,actor_type,actor_id,joined_at) VALUES(?,?,?,?)").run(id, recipientType, recipientId, stamp);
  })();
  res.status(201).json({ id });
});

router.get("/conversations/:id/messages", (req, res) => {
  const userId = authenticatedId(req);
  const member = db.prepare("SELECT 1 AS yes FROM conversation_members WHERE conversation_id=? AND actor_type='user' AND actor_id=?").get(req.params.id, userId);
  if (!member) return res.status(404).json({ error: "Conversation not found." });
  const messages = db.prepare("SELECT m.id,m.sender_type AS senderType,m.sender_id AS senderId,m.content,m.shared_type AS sharedType,m.shared_id AS sharedId,m.created_at AS createdAt,CASE WHEN m.sender_type='user' THEN COALESCE(wp.username,u.username) ELSE ch.username END AS username,CASE WHEN m.sender_type='user' THEN COALESCE(wp.display_name,u.display_name) ELSE ch.name END AS displayName,CASE WHEN m.sender_type='user' THEN COALESCE(wp.avatar_url,u.avatar_url) ELSE ch.avatar_url END AS avatarUrl FROM messages m LEFT JOIN users u ON m.sender_type='user' AND u.id=m.sender_id LEFT JOIN characters ch ON m.sender_type='character' AND ch.id=m.sender_id LEFT JOIN conversations cv ON cv.id=m.conversation_id LEFT JOIN world_profiles wp ON wp.world_id=cv.world_id AND wp.user_id=m.sender_id WHERE m.conversation_id=? ORDER BY m.created_at ASC LIMIT 300")
    .all(req.params.id);
  res.json({ messages });
});

router.post("/conversations/:id/messages", (req, res) => {
  const userId = authenticatedId(req);
  const conversation=db.prepare("SELECT c.world_id AS worldId,c.kind FROM conversations c JOIN conversation_members cm ON cm.conversation_id=c.id AND cm.actor_type='user' AND cm.actor_id=? WHERE c.id=?")
    .get(userId,req.params.id) as {worldId:string|null;kind:string}|undefined;
  if (!conversation) return res.status(404).json({ error: "Conversation not found." });
  const parsed = z.object({
    content:z.string().trim().min(1).max(4000),
    targetType:z.enum(["character"]).optional(),
    targetId:z.string().min(1).max(80).optional()
  }).refine(value=>Boolean(value.targetType)===Boolean(value.targetId)).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Messages must contain 1–4,000 characters and an optional valid character target." });
  let sharedType:string|null=null,sharedId:string|null=null;
  if(parsed.data.targetId){
    const godfatherMember=db.prepare("SELECT 1 FROM conversation_members cm JOIN characters ch ON ch.id=cm.actor_id WHERE cm.conversation_id=? AND cm.actor_type='character' AND lower(ch.username)='godfather'").get(req.params.id);
    if(!godfatherMember||!conversation.worldId)return res.status(400).json({error:"Character targeting is available only in a Godfather world conversation."});
    const target=db.prepare("SELECT id,owner_id AS ownerId FROM characters WHERE id=?").get(parsed.data.targetId) as {id:string;ownerId:string}|undefined;
    if(!target||!db.prepare("SELECT 1 FROM world_characters WHERE world_id=? AND character_id=?").get(conversation.worldId,target.id)){
      return res.status(404).json({error:"Choose a character profile from this world."});
    }
    promoteCharacter(conversation.worldId,target.id,target.ownerId,"was explicitly selected by the user as a Godfather target");
    ensureCharacterSoul(conversation.worldId,target.id,target.ownerId);
    sharedType="character_target";sharedId=target.id;
  }
  const id=newId(),stamp=now();
  db.prepare("INSERT INTO messages (id,conversation_id,sender_type,sender_id,content,shared_type,shared_id,created_at) VALUES(?,?,'user',?,?,?,?,?)")
    .run(id,req.params.id,userId,parsed.data.content,sharedType,sharedId,stamp);
  db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(stamp,req.params.id);
  recordEvent({worldId:conversation.worldId,actorType:"user",actorId:userId,type:"dm.sent",entityId:id,visibility:"private"});
  if(conversation.kind==="group") enqueueJob("group_chat_burst",{conversationId:req.params.id,force:true},"group-burst-user:"+id);
  else enqueueCharacterReply(req.params.id,userId);
  res.status(201).json({id,createdAt:stamp,sharedType,sharedId});
});
router.get("/notifications", (req, res) => {
  const userId=authenticatedId(req);
  const notifications=db.prepare(`
    SELECT n.id,n.kind,n.message,n.entity_id AS entityId,n.world_id AS worldId,n.read_at AS readAt,n.created_at AS createdAt,
      n.actor_type AS actorType,n.actor_id AS actorId,
      CASE WHEN n.actor_type='user' THEN u.username ELSE ch.username END AS username,
      CASE WHEN n.actor_type='user' THEN u.display_name ELSE ch.name END AS displayName,
      CASE WHEN n.actor_type='user' THEN u.avatar_url ELSE ch.avatar_url END AS avatarUrl,
      (SELECT m.conversation_id FROM messages m WHERE m.id=n.entity_id LIMIT 1) AS conversationId,
      CASE
        WHEN n.kind='post_comment' THEN (SELECT c.post_id FROM comments c WHERE c.id=n.entity_id LIMIT 1)
        WHEN n.kind='post_like' THEN n.entity_id
        ELSE NULL
      END AS postId
    FROM notifications n
    LEFT JOIN users u ON n.actor_type='user' AND u.id=n.actor_id
    LEFT JOIN characters ch ON n.actor_type='character' AND ch.id=n.actor_id
    WHERE n.user_id=? ORDER BY n.created_at DESC LIMIT 80
  `).all(userId);
  res.json({notifications});
});

router.patch("/profile", (req, res) => {
  const userId = authenticatedId(req);
  const parsed = z.object({
    displayName: z.string().trim().min(1).max(60),
    bio: z.string().max(160),
    avatarUrl: z.string().url().max(1000).optional().nullable()
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Check the display name, bio and avatar URL." });
  db.prepare("UPDATE users SET display_name=?,bio=?,avatar_url=?,updated_at=? WHERE id=?")
    .run(parsed.data.displayName, parsed.data.bio, parsed.data.avatarUrl ?? null, now(), userId);
  res.json({ user: userFromRequest(userId) });
});


router.get("/users/:id", (req, res) => {
  const userId = authenticatedId(req);
  const account = db.prepare("SELECT id,username,display_name AS displayName,bio,avatar_url AS avatarUrl,created_at AS createdAt,(SELECT COUNT(*) FROM follows WHERE following_id=users.id) AS followerCount,(SELECT COUNT(*) FROM follows WHERE follower_id=users.id) AS followingCount FROM users WHERE id=?")
    .get(req.params.id) as {id:string;username:string;displayName:string;bio:string;avatarUrl:string|null;createdAt:string}|undefined;
  if (!account) return res.status(404).json({error:"Account not found."});
  const following = Boolean(db.prepare("SELECT 1 FROM follows WHERE follower_id=? AND following_id=?").get(userId,account.id));
  const rawPosts = db.prepare(`
    SELECT p.id,p.owner_id AS ownerId,p.world_id AS worldId,p.content,p.visibility,p.created_at AS createdAt,p.hacked AS hacked,p.media_url AS mediaUrl,p.image_prompt AS imagePrompt,p.media_kind AS mediaKind,
      u.username,u.display_name AS displayName,u.avatar_url AS avatarUrl,
      (SELECT COUNT(*) FROM post_likes l WHERE l.post_id=p.id)+(SELECT COUNT(*) FROM character_likes cl WHERE cl.post_id=p.id) AS likeCount,
      (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id) AS commentCount,
      EXISTS(SELECT 1 FROM post_likes l WHERE l.post_id=p.id AND l.user_id=?) AS liked,
      EXISTS(SELECT 1 FROM saved_posts s WHERE s.post_id=p.id AND s.user_id=?) AS saved
    FROM posts p JOIN users u ON u.id=p.owner_id
    LEFT JOIN world_profiles wp ON wp.world_id=p.world_id AND wp.user_id=p.owner_id
    WHERE p.owner_id=? AND (p.visibility='public' OR p.visibility='followers' OR p.owner_id=?)
    ORDER BY p.created_at DESC LIMIT 40
  `).all(userId,userId,account.id,userId) as Array<PostRecord & {ownerId:string;worldId:string|null;visibility:string}>;
  const posts = rawPosts.filter(item=>canReadPost(userId,item));
  const activeWorld=db.prepare("SELECT world_id AS worldId FROM user_world_sessions WHERE user_id=?").get(userId) as {worldId:string|null}|undefined;
  if(account.id!==userId&&activeWorld?.worldId){
    db.prepare("INSERT INTO profile_views (target_user_id,world_id,viewer_type,viewer_id,first_viewed_at,last_viewed_at) VALUES(?,?,'user',?,?,?) ON CONFLICT(target_user_id,world_id,viewer_type,viewer_id) DO UPDATE SET last_viewed_at=excluded.last_viewed_at")
      .run(account.id,activeWorld.worldId,userId,now(),now());
  }
  res.json({user:{...account,following,postCount:posts.length},posts});
});

router.get("/users/:id/insights",(req,res)=>{
  const userId=authenticatedId(req);
  if(req.params.id!==userId)return res.status(404).json({error:"Insights not found."});
  const postStats=db.prepare(`SELECT p.id,p.content,p.created_at AS createdAt,
    (SELECT COUNT(*) FROM post_likes l WHERE l.post_id=p.id)+(SELECT COUNT(*) FROM character_likes cl WHERE cl.post_id=p.id) AS likes,
    (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id) AS comments,
    (SELECT COUNT(*) FROM post_views v WHERE v.post_id=p.id) AS views
    FROM posts p WHERE p.owner_id=? ORDER BY p.created_at DESC LIMIT 60`).all(userId);
  const stories=db.prepare(`SELECT s.id,s.content,s.created_at AS createdAt,s.expires_at AS expiresAt,
    (SELECT COUNT(*) FROM story_views v WHERE v.story_id=s.id) AS views,
    (SELECT COUNT(*) FROM story_reactions r WHERE r.story_id=s.id) AS reactions
    FROM stories s WHERE s.owner_id=? ORDER BY s.created_at DESC LIMIT 60`).all(userId);
  const visits=db.prepare("SELECT COUNT(*) AS count FROM profile_views WHERE target_user_id=?").get(userId) as {count:number};
  const profileVisitors=db.prepare(`SELECT v.viewer_type AS viewerType,
    CASE WHEN v.viewer_type='user' THEN u.id ELSE c.id END AS id,
    CASE WHEN v.viewer_type='user' THEN u.username ELSE c.username END AS username,
    CASE WHEN v.viewer_type='user' THEN u.display_name ELSE c.name END AS displayName,
    CASE WHEN v.viewer_type='user' THEN u.avatar_url ELSE c.avatar_url END AS avatarUrl,
    COALESCE(wc.role,'account') AS role,w.name AS worldName,v.last_viewed_at AS lastViewedAt
    FROM profile_views v LEFT JOIN users u ON v.viewer_type='user' AND u.id=v.viewer_id
    LEFT JOIN characters c ON v.viewer_type='character' AND c.id=v.viewer_id
    LEFT JOIN world_characters wc ON wc.world_id=v.world_id AND wc.character_id=c.id
    LEFT JOIN worlds w ON w.id=v.world_id
    WHERE v.target_user_id=?
    ORDER BY CASE WHEN v.viewer_type='character' THEN CASE wc.role WHEN 'main' THEN 0 WHEN 'guide' THEN 1 ELSE 2 END ELSE 3 END,v.last_viewed_at DESC LIMIT 150`).all(userId);
  const summary=db.prepare(`SELECT
    (SELECT COUNT(*) FROM posts WHERE owner_id=?) AS posts,
    (SELECT COUNT(*) FROM post_likes l JOIN posts p ON p.id=l.post_id WHERE p.owner_id=?)+(SELECT COUNT(*) FROM character_likes l JOIN posts p ON p.id=l.post_id WHERE p.owner_id=?) AS likes,
    (SELECT COUNT(*) FROM comments c JOIN posts p ON p.id=c.post_id WHERE p.owner_id=?) AS comments,
    (SELECT COUNT(*) FROM post_views v JOIN posts p ON p.id=v.post_id WHERE p.owner_id=?) AS postViews`).get(userId,userId,userId,userId,userId) as {posts:number;likes:number;comments:number;postViews:number}|undefined;
  res.json({summary:{posts:summary?.posts??0,likes:summary?.likes??0,comments:summary?.comments??0,postViews:summary?.postViews??0,profileVisits:visits.count},posts:postStats,stories,profileVisitors});
});
router.get("/users/:id/followers",(req,res)=>{
  const userId=authenticatedId(req);
  if(!db.prepare("SELECT 1 FROM users WHERE id=?").get(req.params.id))return res.status(404).json({error:"Account not found."});
  const users=db.prepare(`SELECT u.id,u.username,u.display_name AS displayName,u.avatar_url AS avatarUrl,
    EXISTS(SELECT 1 FROM follows f2 WHERE f2.follower_id=? AND f2.following_id=u.id) AS following
    FROM follows f JOIN users u ON u.id=f.follower_id WHERE f.following_id=? ORDER BY f.created_at DESC LIMIT 250`)
    .all(userId,req.params.id);
  res.json({users});
});
router.get("/users/:id/following",(req,res)=>{
  const userId=authenticatedId(req);
  if(!db.prepare("SELECT 1 FROM users WHERE id=?").get(req.params.id))return res.status(404).json({error:"Account not found."});
  const users=db.prepare(`SELECT u.id,u.username,u.display_name AS displayName,u.avatar_url AS avatarUrl,
    EXISTS(SELECT 1 FROM follows f2 WHERE f2.follower_id=? AND f2.following_id=u.id) AS following
    FROM follows f JOIN users u ON u.id=f.following_id WHERE f.follower_id=? ORDER BY f.created_at DESC LIMIT 250`)
    .all(userId,req.params.id);
  res.json({users});
});

router.post("/users/:id/follow", (req, res) => {
  const userId = authenticatedId(req);
  if (req.params.id === userId) return res.status(400).json({ error: "You cannot follow your own account." });
  const target = db.prepare("SELECT id FROM users WHERE id=?").get(req.params.id);
  if (!target) return res.status(404).json({ error: "Account not found." });
  const existing = db.prepare("SELECT 1 AS yes FROM follows WHERE follower_id=? AND following_id=?").get(userId, req.params.id);
  if (existing) db.prepare("DELETE FROM follows WHERE follower_id=? AND following_id=?").run(userId, req.params.id);
  else db.prepare("INSERT INTO follows (follower_id,following_id,created_at) VALUES(?,?,?)").run(userId, req.params.id, now());
  res.json({ following: !existing });
});

router.post("/posts/:id/repost", (req, res) => {
  const userId = authenticatedId(req);
  const original = db.prepare("SELECT id,world_id,content FROM posts WHERE id=? AND (visibility='public' OR owner_id=?)")
    .get(req.params.id, userId) as { id: string; world_id: string | null; content: string } | undefined;
  if (!original) return res.status(404).json({ error: "Post not found." });
  const id = newId();
  const stamp = now();
  db.prepare("INSERT INTO posts (id,owner_id,world_id,content,visibility,created_at,updated_at) VALUES(?,?,?,?,'public',?,?)")
    .run(id, userId, original.world_id, original.content, stamp, stamp);
  recordEvent({ worldId: original.world_id, actorType: "user", actorId: userId, type: "post.reposted", entityId: original.id, metadata: { repostId: id } });
  res.status(201).json({ id });
});

router.post("/posts/:id/share", (req, res) => {
  const userId = authenticatedId(req);
  const original = db.prepare("SELECT id,owner_id AS ownerId,world_id AS worldId,visibility FROM posts WHERE id=?").get(req.params.id) as {id:string;ownerId:string;worldId:string|null;visibility:string}|undefined;
  if (!original || !canReadPost(userId,original)) return res.status(404).json({ error: "Post not found." });
  recordEvent({ worldId: original.worldId, actorType: "user", actorId: userId, type: "post.shared", entityId: original.id });
  res.json({ url: "/?post=" + original.id });
});

router.get("/search", (req, res) => {
  const userId = authenticatedId(req);
  const query = boundedText(req.query.q, 80);
  if (query.length < 2) return res.json({ users: [], characters: [], worlds: [], posts: [] });
  const needle = "%" + query.replace(/[%_]/g, "") + "%";
  const users = db.prepare("SELECT u.id,u.username,u.display_name AS displayName,u.avatar_url AS avatarUrl,EXISTS(SELECT 1 FROM follows f WHERE f.follower_id=? AND f.following_id=u.id) AS following FROM users u WHERE (u.username LIKE ? OR u.display_name LIKE ?) AND u.id<>? LIMIT 12").all(userId, needle, needle, userId);
  const activeWorld=db.prepare("SELECT world_id AS worldId FROM user_world_sessions WHERE user_id=?").get(userId) as {worldId:string|null}|undefined;
  const characters = db.prepare(`SELECT DISTINCT c.id,c.name,c.username,c.bio,c.avatar_url AS avatarUrl,
    COALESCE(wc.role,'library') AS role
    FROM characters c LEFT JOIN world_characters wc ON wc.character_id=c.id
    WHERE (c.owner_id=? OR (? IS NOT NULL AND wc.world_id=? AND EXISTS(SELECT 1 FROM world_members wm WHERE wm.world_id=wc.world_id AND wm.user_id=? AND wm.status='active')))
      AND (c.name LIKE ? OR c.username LIKE ?)
    ORDER BY CASE wc.role WHEN 'main' THEN 0 WHEN 'guide' THEN 1 WHEN 'stranger' THEN 2 ELSE 3 END,c.name LIMIT 20`)
    .all(userId,activeWorld?.worldId??null,activeWorld?.worldId??null,userId,needle,needle);
  const worlds = db.prepare("SELECT id,name,description FROM worlds WHERE owner_id=? AND (name LIKE ? OR description LIKE ?) LIMIT 12").all(userId, needle, needle);
  const rawPosts = db.prepare(`
    SELECT p.id,p.owner_id AS ownerId,p.world_id AS worldId,p.content,p.visibility,p.created_at AS createdAt,p.hacked AS hacked,p.media_url AS mediaUrl,p.image_prompt AS imagePrompt,p.media_kind AS mediaKind,
      CASE WHEN p.actor_type='character' THEN ch.username ELSE COALESCE(wp.username,u.username) END AS username,
      CASE WHEN p.actor_type='character' THEN ch.name ELSE COALESCE(wp.display_name,u.display_name) END AS displayName,
      CASE WHEN p.actor_type='character' THEN ch.avatar_url ELSE COALESCE(wp.avatar_url,u.avatar_url) END AS avatarUrl,
      (SELECT COUNT(*) FROM post_likes l WHERE l.post_id=p.id)+(SELECT COUNT(*) FROM character_likes cl WHERE cl.post_id=p.id) AS likeCount,
      (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id) AS commentCount
    FROM posts p JOIN users u ON u.id=p.owner_id
    LEFT JOIN world_profiles wp ON wp.world_id=p.world_id AND wp.user_id=p.owner_id
    LEFT JOIN characters ch ON p.actor_type='character' AND ch.id=p.actor_id
    WHERE (p.visibility='public' OR p.owner_id=? OR (p.visibility='followers' AND EXISTS(SELECT 1 FROM follows f WHERE f.follower_id=? AND f.following_id=p.owner_id)))
      AND p.content LIKE ? ORDER BY p.created_at DESC LIMIT 30
  `).all(userId,userId,needle) as Array<PostRecord & {ownerId:string;worldId:string|null;visibility:string}>;
  const posts = rawPosts.filter(item=>canReadPost(userId,item)).slice(0,12);
  res.json({ users, characters, worlds, posts });
});

router.get("/settings/ai/catalog", (_req, res) => res.json({ providers: providerCatalog }));
router.get("/settings/ai/providers", (req, res) => res.json({ providers: listProviders(authenticatedId(req)) }));
router.get("/settings/ai/usage", (req, res) => res.json({ usage: usageSummary(authenticatedId(req)) }));

router.post("/settings/ai/providers/test", async (req, res) => {
  const parsed = credentialsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Check the provider, API key and model fields." });
  try {
    const result = await testProvider(parsed.data as ProviderInput);
    return res.json(result);
  } catch (error) {
    return res.status(400).json({ error: error instanceof Error ? error.message : "Connection test failed." });
  }
});

router.post("/settings/ai/providers", async (req, res) => {
  const parsed = credentialsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Check the provider, API key and model fields." });
  try {
    const userId=authenticatedId(req);
    const provider = await saveProvider(userId, parsed.data as ProviderInput);
    const events=db.prepare("SELECT se.id FROM social_events se JOIN worlds w ON w.id=se.world_id WHERE w.owner_id=? AND se.processing_status='blocked' AND se.created_at>datetime('now','-14 day')").all(userId) as Array<{id:string}>;
    for(const event of events){
      db.prepare("UPDATE social_events SET processing_status='queued' WHERE id=?").run(event.id);
      db.prepare("UPDATE social_event_deliveries SET status='pending',error=NULL WHERE event_id=? AND status='failed'").run(event.id);
      enqueueJob("social_event",{eventId:event.id},"social-event-retry:"+event.id+":"+Date.now());
    }
    return res.status(201).json({ provider });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not save provider settings.";
    return res.status(400).json({ error: message });
  }
});

router.delete("/settings/ai/providers/:id", (req, res) => {
  const deleted = deleteProvider(authenticatedId(req), req.params.id);
  if (!deleted) return res.status(404).json({ error: "Provider configuration not found." });
  res.json({ deleted: true });
});

router.get("/worlds/:id/clock", (req, res) => {
  const userId=authenticatedId(req);
  if(!isWorldMember(req.params.id,userId)) return res.status(404).json({error:"World not found."});
  const world = db.prepare('SELECT day_number AS dayNumber,"current_date" AS currentDate,"current_time" AS currentTime,paused,time_scale AS timeScale FROM worlds WHERE id=?')
    .get(req.params.id);
  if (!world) return res.status(404).json({ error: "World not found." });
  res.json({ clock: world });
});

router.post("/worlds/:id/clock/:action", (req, res) => {
  const userId = authenticatedId(req);
  if(!isWorldMember(req.params.id,userId)) return res.status(404).json({error:"World not found."});
  const world = db.prepare('SELECT id,day_number,"current_date","current_time",paused FROM worlds WHERE id=?')
    .get(req.params.id) as { id: string; day_number: number; current_date: string; current_time: string; paused: number } | undefined;
  if (!world) return res.status(404).json({ error: "World not found." });
  const action = req.params.action;
  if (action === "pause" || action === "resume") {
    db.prepare("UPDATE worlds SET paused=?,updated_at=? WHERE id=?").run(action === "pause" ? 1 : 0, now(), world.id);
  } else if (action === "advance") {
    const date = new Date(world.current_date + "T" + world.current_time + ":00.000Z");
    if (Number.isNaN(date.getTime())) return res.status(409).json({ error: "This world's saved clock value is invalid." });
    date.setUTCHours(date.getUTCHours() + 1);
    db.prepare('UPDATE worlds SET day_number=?,"current_date"=?,"current_time"=?,updated_at=? WHERE id=?')
      .run(world.day_number + (date.toISOString().slice(0, 10) !== world.current_date ? 1 : 0), date.toISOString().slice(0, 10), date.toISOString().slice(11, 16), now(), world.id);
  } else return res.status(400).json({ error: "Unknown clock action." });
  const updated = db.prepare('SELECT day_number AS dayNumber,"current_date" AS currentDate,"current_time" AS currentTime,paused FROM worlds WHERE id=?').get(world.id);
  res.json({ clock: updated });
});
