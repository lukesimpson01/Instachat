import { Router } from "express";
import { z } from "zod";
import { mkdir,writeFile,unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { db,newId,now } from "./db.js";
import { requireAuth,authenticatedId } from "./auth.js";
import { enqueueJob } from "./queue.js";
import { enqueueCharacterReply } from "./messaging.js";
import { isWorldMember,isWorldOwner,canAccessConversation,canReadPost } from "./permissions.js";
import { getRelationships } from "./relationships.js";
import { searchMemories } from "./memory.js";
import { getUserProgression,awardExperience } from "./progression.js";
import { modelRouting,saveModelRouting,generateWithAI } from "./ai.js";
import { ensureGodfatherForWorld,sendGodfatherIntro } from "./godfather.js";
import { ensureCharacterSoul,resetCharacterSoul } from "./souls.js";

export const extendedRouter=Router();
extendedRouter.use(requireAuth);

function world404(worldId:string,userId:string) {
  return isWorldMember(worldId,userId);
}
function getSettings(userId:string) {
  const row=db.prepare("SELECT settings_json AS settings FROM user_simulation_settings WHERE user_id=?").get(userId) as {settings:string}|undefined;
  const defaults={
    autonomyEnabled:true,socialFrequency:"balanced",proactiveDMs:true,proactiveDMFrequency:"balanced",
    quietHoursStart:"23:00",quietHoursEnd:"08:00",groupChatsEnabled:true,
    notificationsEnabled:true,characterToCharacterActivity:true
  };
  return {...defaults,...(row?JSON.parse(row.settings):{})};
}
function saveSettings(userId:string,settings:Record<string,unknown>) {
  db.prepare("INSERT INTO user_simulation_settings (user_id,settings_json,updated_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET settings_json=excluded.settings_json,updated_at=excluded.updated_at")
    .run(userId,JSON.stringify(settings),now());
}

extendedRouter.get("/settings/ai/routing",(req,res)=>{
  res.json(modelRouting(authenticatedId(req)));
});
extendedRouter.patch("/settings/ai/routing",(req,res)=>{
  const userId=authenticatedId(req);
  const parsed=z.object({
    routes:z.array(z.object({
      task:z.enum(["chat","social_decision","comment","post","story","memory","world_generation","character_research","personality_generation","relationship_reasoning","image_verification","structured_output"]),
      providerConfigId:z.string().nullable().optional(),model:z.string().max(120).nullable().optional()
    })).max(20)
  }).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Invalid model routing configuration."});
  try { return res.json(saveModelRouting(userId,parsed.data.routes)); }
  catch(error) { return res.status(400).json({error:error instanceof Error?error.message:"Could not save model routing."}); }
});

extendedRouter.get("/settings/simulation",(req,res)=>{
  res.json({settings:getSettings(authenticatedId(req))});
});
extendedRouter.patch("/settings/simulation",(req,res)=>{
  const userId=authenticatedId(req);
  const parsed=z.object({
    autonomyEnabled:z.boolean().optional(),
    socialFrequency:z.enum(["rare","low","balanced","high"]).optional(),
    proactiveDMs:z.boolean().optional(),
    proactiveDMFrequency:z.enum(["rare","low","balanced","high"]).optional(),
    quietHoursStart:z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
    quietHoursEnd:z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
    groupChatsEnabled:z.boolean().optional(),
    notificationsEnabled:z.boolean().optional(),
    characterToCharacterActivity:z.boolean().optional()
  }).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Invalid simulation settings."});
  const current=getSettings(userId);
  saveSettings(userId,{...current,...parsed.data});
  res.json({settings:getSettings(userId)});
});

extendedRouter.post("/worlds/:id/simulate",(req,res)=>{
  const userId=authenticatedId(req);
  if(!world404(req.params.id,userId)) return res.status(404).json({error:"World not found."});
  const events=db.prepare("SELECT id FROM social_events WHERE world_id=? AND processing_status IN ('queued','blocked') ORDER BY created_at ASC LIMIT 100").all(req.params.id) as Array<{id:string}>;
  db.prepare("UPDATE social_events SET processing_status='queued' WHERE world_id=? AND processing_status='blocked'").run(req.params.id);
  for(const event of events) enqueueJob("social_event",{eventId:event.id},"manual-social-event:"+event.id+":"+Date.now());
  const job=enqueueJob("world_tick",{worldId:req.params.id,tickKey:String(Math.floor(Date.now()/60000))},"manual-world-tick:"+req.params.id+":"+Date.now());
  res.status(202).json({queuedEvents:events.length,worldTickQueued:Boolean(job)});
});

extendedRouter.get("/worlds/:id/settings",(req,res)=>{
  const userId=authenticatedId(req);
  if(!world404(req.params.id,userId)) return res.status(404).json({error:"World not found."});
  const row=db.prepare("SELECT settings_json AS settings,updated_at AS updatedAt FROM world_settings WHERE world_id=?").get(req.params.id) as {settings:string;updatedAt:string}|undefined;
  res.json({settings:row?JSON.parse(row.settings):{},updatedAt:row?.updatedAt??null});
});
extendedRouter.patch("/worlds/:id/settings",(req,res)=>{
  const userId=authenticatedId(req);
  if(!isWorldOwner(req.params.id,userId)) return res.status(404).json({error:"World not found."});
  const parsed=z.object({
    autonomyEnabled:z.boolean().optional(),socialFrequency:z.enum(["rare","low","balanced","high"]).optional(),
    proactiveDMs:z.boolean().optional(),groupChatsEnabled:z.boolean().optional(),
    clockEnabled:z.boolean().optional(),realMinutesPerGameHour:z.number().min(1).max(1440).optional(),
    quietHoursStart:z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
    quietHoursEnd:z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullable().optional()
  }).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Invalid world settings."});
  const previous=db.prepare("SELECT settings_json FROM world_settings WHERE world_id=?").get(req.params.id) as {settings_json:string}|undefined;
  const next={...(previous?JSON.parse(previous.settings_json):{}),...parsed.data};
  db.prepare("INSERT INTO world_settings (world_id,settings_json,updated_at) VALUES(?,?,?) ON CONFLICT(world_id) DO UPDATE SET settings_json=excluded.settings_json,updated_at=excluded.updated_at")
    .run(req.params.id,JSON.stringify(next),now());
  res.json({settings:next});
});

extendedRouter.get("/worlds/:worldId/characters/:characterId/autonomy",(req,res)=>{
  const userId=authenticatedId(req);
  if(!world404(req.params.worldId,userId)) return res.status(404).json({error:"World not found."});
  const member=db.prepare("SELECT 1 FROM world_characters WHERE world_id=? AND character_id=?").get(req.params.worldId,req.params.characterId);
  if(!member) return res.status(404).json({error:"Character not found in this world."});
  db.prepare("INSERT OR IGNORE INTO character_autonomy (world_id,character_id,updated_at) VALUES(?,?,?)").run(req.params.worldId,req.params.characterId,now());
  const autonomy=db.prepare("SELECT sociability,initiative,posting_frequency AS postingFrequency,comment_frequency AS commentFrequency,messaging_frequency AS messagingFrequency,group_participation AS groupParticipation,preferred_topics_json AS preferredTopics,quiet_start AS quietStart,quiet_end AS quietEnd,enabled FROM character_autonomy WHERE world_id=? AND character_id=?")
    .get(req.params.worldId,req.params.characterId);
  res.json({autonomy});
});
extendedRouter.patch("/worlds/:worldId/characters/:characterId/autonomy",(req,res)=>{
  const userId=authenticatedId(req);
  if(!isWorldOwner(req.params.worldId,userId)) return res.status(404).json({error:"World not found."});
  const member=db.prepare("SELECT 1 FROM world_characters WHERE world_id=? AND character_id=?").get(req.params.worldId,req.params.characterId);
  if(!member) return res.status(404).json({error:"Character not found in this world."});
  const parsed=z.object({
    sociability:z.number().min(0).max(100).optional(),initiative:z.number().min(0).max(100).optional(),
    postingFrequency:z.number().min(0).max(100).optional(),commentFrequency:z.number().min(0).max(100).optional(),
    messagingFrequency:z.number().min(0).max(100).optional(),groupParticipation:z.number().min(0).max(100).optional(),
    preferredTopics:z.array(z.string().trim().min(1).max(60)).max(20).optional(),
    quietStart:z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
    quietEnd:z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
    enabled:z.boolean().optional()
  }).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Invalid character autonomy settings."});
  db.prepare("INSERT OR IGNORE INTO character_autonomy (world_id,character_id,updated_at) VALUES(?,?,?)").run(req.params.worldId,req.params.characterId,now());
  const d=parsed.data;
  const current=db.prepare("SELECT * FROM character_autonomy WHERE world_id=? AND character_id=?").get(req.params.worldId,req.params.characterId) as Record<string,unknown>;
  const next={
    sociability:d.sociability??current.sociability,initiative:d.initiative??current.initiative,
    posting_frequency:d.postingFrequency??current.posting_frequency,comment_frequency:d.commentFrequency??current.comment_frequency,
    messaging_frequency:d.messagingFrequency??current.messaging_frequency,group_participation:d.groupParticipation??current.group_participation,
    preferred_topics_json:JSON.stringify(d.preferredTopics??JSON.parse(String(current.preferred_topics_json))),
    quiet_start:d.quietStart===undefined?current.quiet_start:d.quietStart,
    quiet_end:d.quietEnd===undefined?current.quiet_end:d.quietEnd,enabled:d.enabled===undefined?current.enabled:(d.enabled?1:0)
  };
  db.prepare("UPDATE character_autonomy SET sociability=?,initiative=?,posting_frequency=?,comment_frequency=?,messaging_frequency=?,group_participation=?,preferred_topics_json=?,quiet_start=?,quiet_end=?,enabled=?,updated_at=? WHERE world_id=? AND character_id=?")
    .run(next.sociability,next.initiative,next.posting_frequency,next.comment_frequency,next.messaging_frequency,next.group_participation,next.preferred_topics_json,next.quiet_start,next.quiet_end,next.enabled,now(),req.params.worldId,req.params.characterId);
  res.json({saved:true});
});

extendedRouter.get("/worlds/:worldId/characters/:characterId/relationships",(req,res)=>{
  const userId=authenticatedId(req);
  if(!world404(req.params.worldId,userId)) return res.status(404).json({error:"World not found."});
  const membership=db.prepare("SELECT 1 FROM world_characters WHERE world_id=? AND character_id=?").get(req.params.worldId,req.params.characterId);
  if(!membership) return res.status(404).json({error:"Character not found."});
  res.json({relationships:getRelationships(req.params.worldId,req.params.characterId)});
});

extendedRouter.get("/characters/:id/memories",(req,res)=>{
  const userId=authenticatedId(req);
  const worldId=String(req.query.worldId??"");
  if(!worldId||!world404(worldId,userId)) return res.status(404).json({error:"World not found."});
  const member=db.prepare("SELECT 1 FROM world_characters wc JOIN characters c ON c.id=wc.character_id WHERE wc.world_id=? AND wc.character_id=? AND (c.owner_id=? OR EXISTS(SELECT 1 FROM worlds w WHERE w.id=wc.world_id AND w.owner_id=?))")
    .get(worldId,req.params.id,userId,userId);
  if(!member) return res.status(404).json({error:"Character not found."});
  const memories=db.prepare("SELECT id,summary,details,memory_type AS memoryType,source_type AS sourceType,importance,emotional_weight AS emotionalWeight,created_at AS createdAt FROM character_memories WHERE character_id=? AND world_id=? AND privacy_scope='world' ORDER BY importance DESC,created_at DESC LIMIT 100")
    .all(req.params.id,worldId);
  res.json({memories});
});
extendedRouter.post("/characters/:id/memories/search",(req,res)=>{
  const userId=authenticatedId(req);
  const parsed=z.object({worldId:z.string(),query:z.string().trim().max(500).default(""),conversationId:z.string().optional().nullable(),limit:z.number().int().min(1).max(20).optional()}).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Invalid memory search."});
  if(!world404(parsed.data.worldId,userId)) return res.status(404).json({error:"World not found."});
  const member=db.prepare("SELECT 1 FROM world_characters WHERE world_id=? AND character_id=?").get(parsed.data.worldId,req.params.id);
  if(!member) return res.status(404).json({error:"Character not found."});
  if(parsed.data.conversationId && !canAccessConversation(parsed.data.conversationId,userId)) return res.status(404).json({error:"Conversation not found."});
  const memories=searchMemories({characterId:req.params.id,worldId:parsed.data.worldId,query:parsed.data.query,conversationId:parsed.data.conversationId,limit:parsed.data.limit});
  res.json({memories});
});

extendedRouter.get("/group-chats",(req,res)=>{
  const userId=authenticatedId(req);
  const rows=db.prepare(`SELECT c.id,c.world_id AS worldId,c.title,c.updated_at AS updatedAt,
    g.context,g.autonomous,g.pace,g.max_messages_per_burst AS maxMessages,g.participation_mode AS participationMode,g.paused,
    (SELECT COUNT(*) FROM conversation_members cm2 WHERE cm2.conversation_id=c.id AND cm2.actor_type='character') AS characterCount,
    (SELECT m.content FROM messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS lastMessage
    FROM conversations c JOIN group_chat_settings g ON g.conversation_id=c.id
    JOIN conversation_members cm ON cm.conversation_id=c.id AND cm.actor_type='user' AND cm.actor_id=?
    WHERE c.kind='group' ORDER BY c.updated_at DESC`).all(userId);
  res.json({groups:rows});
});
extendedRouter.post("/group-chats",(req,res)=>{
  const userId=authenticatedId(req);
  const parsed=z.object({
    worldId:z.string(),title:z.string().trim().min(2).max(80),context:z.string().trim().max(2000).default(""),
    characterIds:z.array(z.string()).min(2).max(10),autonomous:z.boolean().default(true),
    pace:z.enum(["slow","balanced","active"]).default("balanced"),
    maxMessages:z.number().int().min(4).max(7).default(5),
    participationMode:z.enum(["observer","participant"]).default("participant")
  }).safeParse(req.body);
  if(!parsed.success||!world404(parsed.data?.worldId??"",userId)) return res.status(400).json({error:"Choose a world, group name and at least two characters from that world."});
  const unique=[...new Set(parsed.data.characterIds)];
  if(unique.length<2) return res.status(400).json({error:"A group needs at least two different characters."});
  const placeholders=unique.map(()=>"?").join(",");
  const chars=db.prepare(`SELECT c.id FROM characters c JOIN world_characters wc ON wc.character_id=c.id WHERE wc.world_id=? AND c.id IN (${placeholders})`).all(parsed.data.worldId,...unique) as Array<{id:string}>;
  if(chars.length!==unique.length) return res.status(400).json({error:"Every character must be a member of this world."});
  const id=newId(),stamp=now();
  db.transaction(()=>{
    db.prepare("INSERT INTO conversations (id,world_id,title,kind,created_at,updated_at) VALUES(?,?,?,'group',?,?)").run(id,parsed.data.worldId,parsed.data.title,stamp,stamp);
    db.prepare("INSERT INTO conversation_members (conversation_id,actor_type,actor_id,joined_at) VALUES(?,'user',?,?)").run(id,userId,stamp);
    for(const characterId of unique) db.prepare("INSERT INTO conversation_members (conversation_id,actor_type,actor_id,joined_at) VALUES(?,'character',?,?)").run(id,characterId,stamp);
    db.prepare("INSERT INTO group_chat_settings (conversation_id,owner_id,context,autonomous,pace,max_messages_per_burst,participation_mode,paused,updated_at) VALUES(?,?,?,?,?,?,?,0,?)")
      .run(id,userId,parsed.data.context,parsed.data.autonomous?1:0,parsed.data.pace,parsed.data.maxMessages,parsed.data.participationMode,stamp);
    db.prepare("INSERT INTO conversation_summaries (conversation_id,summary,updated_at) VALUES(?,?,?)").run(id,"Group chat created: "+parsed.data.context.slice(0,400),stamp);
  })();
  if(parsed.data.autonomous) enqueueJob("group_chat_burst",{conversationId:id},"group-burst-created:"+id);
  res.status(201).json({id});
});
extendedRouter.get("/group-chats/:id",(req,res)=>{
  const userId=authenticatedId(req);
  if(!canAccessConversation(req.params.id,userId)) return res.status(404).json({error:"Group chat not found."});
  const settings=db.prepare("SELECT context,autonomous,pace,max_messages_per_burst AS maxMessages,participation_mode AS participationMode,paused FROM group_chat_settings WHERE conversation_id=?").get(req.params.id);
  const members=db.prepare("SELECT cm.actor_type AS actorType,cm.actor_id AS actorId,COALESCE(c.name,wp.display_name,u.display_name) AS displayName,COALESCE(c.username,wp.username,u.username) AS username,COALESCE(c.avatar_url,wp.avatar_url,u.avatar_url) AS avatarUrl FROM conversation_members cm LEFT JOIN characters c ON cm.actor_type='character' AND c.id=cm.actor_id LEFT JOIN users u ON cm.actor_type='user' AND u.id=cm.actor_id LEFT JOIN conversations cv ON cv.id=cm.conversation_id LEFT JOIN world_profiles wp ON wp.world_id=cv.world_id AND wp.user_id=cm.actor_id WHERE cm.conversation_id=? ORDER BY cm.joined_at").all(req.params.id);
  res.json({settings,members});
});
extendedRouter.patch("/group-chats/:id",(req,res)=>{
  const userId=authenticatedId(req);
  const group=db.prepare("SELECT owner_id AS ownerId FROM group_chat_settings WHERE conversation_id=?").get(req.params.id) as {ownerId:string}|undefined;
  if(!group||group.ownerId!==userId||!canAccessConversation(req.params.id,userId)) return res.status(404).json({error:"Group chat not found."});
  const parsed=z.object({title:z.string().trim().min(2).max(80).optional(),context:z.string().max(2000).optional(),autonomous:z.boolean().optional(),pace:z.enum(["slow","balanced","active"]).optional(),maxMessages:z.number().int().min(4).max(7).optional(),participationMode:z.enum(["observer","participant"]).optional(),paused:z.boolean().optional()}).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Invalid group chat settings."});
  const d=parsed.data;
  if(d.title!==undefined) db.prepare("UPDATE conversations SET title=?,updated_at=? WHERE id=?").run(d.title,now(),req.params.id);
  db.prepare("UPDATE group_chat_settings SET context=COALESCE(?,context),autonomous=COALESCE(?,autonomous),pace=COALESCE(?,pace),max_messages_per_burst=COALESCE(?,max_messages_per_burst),participation_mode=COALESCE(?,participation_mode),paused=COALESCE(?,paused),updated_at=? WHERE conversation_id=?")
    .run(d.context??null,d.autonomous===undefined?null:(d.autonomous?1:0),d.pace??null,d.maxMessages??null,d.participationMode??null,d.paused===undefined?null:(d.paused?1:0),now(),req.params.id);
  res.json({saved:true});
});
extendedRouter.post("/group-chats/:id/participants",(req,res)=>{
  const userId=authenticatedId(req);
  const group=db.prepare("SELECT c.world_id AS worldId,g.owner_id AS ownerId FROM conversations c JOIN group_chat_settings g ON g.conversation_id=c.id WHERE c.id=?").get(req.params.id) as {worldId:string;ownerId:string}|undefined;
  if(!group||group.ownerId!==userId||!canAccessConversation(req.params.id,userId)) return res.status(404).json({error:"Group chat not found."});
  const parsed=z.object({characterId:z.string()}).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Choose a character."});
  const character=db.prepare("SELECT 1 FROM world_characters WHERE world_id=? AND character_id=?").get(group.worldId,parsed.data.characterId);
  if(!character) return res.status(404).json({error:"Character is not in this world."});
  db.prepare("INSERT OR IGNORE INTO conversation_members (conversation_id,actor_type,actor_id,joined_at) VALUES(?,'character',?,?)").run(req.params.id,parsed.data.characterId,now());
  res.json({added:true});
});
extendedRouter.post("/group-chats/:id/messages",(req,res)=>{
  const userId=authenticatedId(req);
  if(!canAccessConversation(req.params.id,userId)) return res.status(404).json({error:"Group chat not found."});
  const parsed=z.object({content:z.string().trim().min(1).max(4000)}).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Messages must contain 1–4,000 characters."});
  const id=newId(),stamp=now();
  db.prepare("INSERT INTO messages (id,conversation_id,sender_type,sender_id,content,created_at) VALUES(?,?,'user',?,?,?)").run(id,req.params.id,userId,parsed.data.content,stamp);
  db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(stamp,req.params.id);
  enqueueJob("group_chat_burst",{conversationId:req.params.id,force:true},"group-burst-msg:"+id);
  res.status(201).json({id,createdAt:stamp});
});

extendedRouter.get("/conversations/:id/shared",(req,res)=>{
  const userId=authenticatedId(req);
  if(!canAccessConversation(req.params.id,userId)) return res.status(404).json({error:"Conversation not found."});
  const items=db.prepare("SELECT id,content_type AS contentType,content_id AS contentId,world_id AS worldId,visibility,created_at AS createdAt FROM shared_content_references WHERE conversation_id=? ORDER BY created_at DESC LIMIT 100").all(req.params.id);
  res.json({items});
});
extendedRouter.post("/conversations/:id/share-content",(req,res)=>{
  const userId=authenticatedId(req);
  if(!canAccessConversation(req.params.id,userId)) return res.status(404).json({error:"Conversation not found."});
  const parsed=z.object({contentType:z.enum(["post","story","profile","world","character"]),contentId:z.string(),note:z.string().trim().max(1000).optional()}).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Choose valid content to share."});
  let worldId:string|null=null,visibility="public";
  if(parsed.data.contentType==="post"){
    const item=db.prepare("SELECT id,owner_id AS ownerId,world_id AS worldId,visibility FROM posts WHERE id=?").get(parsed.data.contentId) as {id:string;ownerId:string;worldId:string|null;visibility:string}|undefined;
    if(!item||!canReadPost(userId,item)) return res.status(404).json({error:"Content not found."});
    worldId=item.worldId;visibility=item.visibility;
  } else if(parsed.data.contentType==="story"){
    const item=db.prepare("SELECT id,owner_id AS ownerId,world_id AS worldId,audience AS visibility,expires_at AS expiresAt FROM stories WHERE id=?").get(parsed.data.contentId) as {id:string;ownerId:string;worldId:string|null;visibility:string;expiresAt:string}|undefined;
    if(!item||item.expiresAt<=now()||(item.visibility==="private"&&item.ownerId!==userId)||(item.worldId&&!world404(item.worldId,userId))) return res.status(404).json({error:"Content not found."});
    worldId=item.worldId;visibility=item.visibility;
  } else if(parsed.data.contentType==="world"){
    const item=db.prepare("SELECT id FROM worlds WHERE id=?").get(parsed.data.contentId) as {id:string}|undefined;
    if(!item||!world404(item.id,userId)) return res.status(404).json({error:"Content not found."});
    worldId=item.id;
  } else if(parsed.data.contentType==="character"){
    const item=db.prepare(`SELECT c.id,c.owner_id AS ownerId,
      (SELECT wc.world_id FROM world_characters wc JOIN world_members wm ON wm.world_id=wc.world_id AND wm.user_id=? AND wm.status='active'
       WHERE wc.character_id=c.id LIMIT 1) AS worldId
      FROM characters c WHERE c.id=? AND (c.owner_id=? OR EXISTS(
        SELECT 1 FROM world_characters wc JOIN world_members wm ON wm.world_id=wc.world_id
        WHERE wc.character_id=c.id AND wm.user_id=? AND wm.status='active'))`)
      .get(userId,parsed.data.contentId,userId,userId) as {id:string;ownerId:string;worldId:string|null}|undefined;
    if(!item) return res.status(404).json({error:"Content not found."});
    worldId=item.worldId;
  } else {
    const item=db.prepare("SELECT id FROM users WHERE id=?").get(parsed.data.contentId) as {id:string}|undefined;
    if(!item) return res.status(404).json({error:"Content not found."});
  }
  const messageId=newId(),refId=newId(),stamp=now();
  db.transaction(()=>{
    db.prepare("INSERT INTO messages (id,conversation_id,sender_type,sender_id,content,shared_type,shared_id,created_at) VALUES(?,?,'user',?,?,?,?,?)")
      .run(messageId,req.params.id,userId,(parsed.data.note || "Shared a "+parsed.data.contentType+".").slice(0,1000),parsed.data.contentType,parsed.data.contentId,stamp);
    db.prepare("INSERT INTO shared_content_references (id,conversation_id,message_id,content_type,content_id,world_id,visibility,created_by_type,created_by_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run(refId,req.params.id,messageId,parsed.data.contentType,parsed.data.contentId,worldId,visibility,"user",userId,stamp);
    db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(stamp,req.params.id);
  })();
  const conversation=db.prepare("SELECT kind FROM conversations WHERE id=?").get(req.params.id) as {kind:string}|undefined;
  if(conversation?.kind==="group"){
    enqueueJob("group_chat_burst",{conversationId:req.params.id,force:true},"group-share:"+messageId);
  } else {
    const hasCharacter=Boolean(db.prepare("SELECT 1 FROM conversation_members WHERE conversation_id=? AND actor_type='character' LIMIT 1").get(req.params.id));
    if(hasCharacter) enqueueCharacterReply(req.params.id,userId);
    const recipients=db.prepare("SELECT actor_id AS userId FROM conversation_members WHERE conversation_id=? AND actor_type='user' AND actor_id<>?").all(req.params.id,userId) as Array<{userId:string}>;
    for(const recipient of recipients){
      db.prepare("INSERT INTO notifications (id,user_id,actor_type,actor_id,kind,entity_id,message,world_id,created_at) VALUES(?,?,'user',?,'shared_content',?,?,?,?)")
        .run(newId(),recipient.userId,userId,messageId,"Shared a "+parsed.data.contentType+" with you.",worldId,stamp);
    }
  }
  res.status(201).json({messageId,referenceId:refId});
});

function createWorldSavepoint(worldId:string,userId:string) {
  const scalar=(sql:string)=>Number((db.prepare(sql).get(worldId) as {count:number}|undefined)?.count??0);
  const snapshot={
    posts:scalar("SELECT COUNT(*) AS count FROM posts WHERE world_id=?"),
    comments:scalar("SELECT COUNT(*) AS count FROM comments c JOIN posts p ON p.id=c.post_id WHERE p.world_id=?"),
    likes:scalar("SELECT COUNT(*) AS count FROM post_likes l JOIN posts p ON p.id=l.post_id WHERE p.world_id=?")+scalar("SELECT COUNT(*) AS count FROM character_likes l JOIN posts p ON p.id=l.post_id WHERE p.world_id=?"),
    stories:scalar("SELECT COUNT(*) AS count FROM stories WHERE world_id=?")+scalar("SELECT COUNT(*) AS count FROM character_story_items WHERE world_id=?"),
    conversations:scalar("SELECT COUNT(*) AS count FROM conversations WHERE world_id=?"),
    messages:scalar("SELECT COUNT(*) AS count FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.world_id=?"),
    relationships:scalar("SELECT COUNT(*) AS count FROM character_relationships WHERE world_id=?"),
    memories:scalar("SELECT COUNT(*) AS count FROM character_memories WHERE world_id=?"),
    socialEvents:scalar("SELECT COUNT(*) AS count FROM social_events WHERE world_id=?"),
    characterActions:scalar("SELECT COUNT(*) AS count FROM character_social_actions WHERE world_id=?"),
    activities:scalar("SELECT COUNT(*) AS count FROM activities WHERE world_id=?"),
    investigations:scalar("SELECT COUNT(*) AS count FROM fictional_investigations WHERE world_id=?"),
    rumours:scalar("SELECT COUNT(*) AS count FROM world_rumours WHERE world_id=?")
  };
  const stamp=now(),id=newId();
  db.prepare("INSERT INTO world_savepoints (id,world_id,saved_by,snapshot_json,created_at) VALUES(?,?,?,?,?)")
    .run(id,worldId,userId,JSON.stringify(snapshot),stamp);
  db.prepare("UPDATE worlds SET updated_at=? WHERE id=?").run(stamp,worldId);
  db.prepare("UPDATE user_world_sessions SET last_saved_at=?,updated_at=? WHERE user_id=?").run(stamp,stamp,userId);
  return {id,createdAt:stamp,counts:snapshot};
}

extendedRouter.get("/world-session",(req,res)=>{
  const userId=authenticatedId(req);
  const session=db.prepare(`SELECT s.world_id AS worldId,s.entered_at AS enteredAt,s.last_saved_at AS lastSavedAt,
    w.name AS worldName FROM user_world_sessions s LEFT JOIN worlds w ON w.id=s.world_id WHERE s.user_id=?`)
    .get(userId) as {worldId:string|null;enteredAt:string|null;lastSavedAt:string|null;worldName:string|null}|undefined;
  if(session?.worldId&&!isWorldMember(session.worldId,userId)){
    db.prepare("UPDATE user_world_sessions SET world_id=NULL,updated_at=? WHERE user_id=?").run(now(),userId);
    return res.json({session:{worldId:null,enteredAt:null,lastSavedAt:session.lastSavedAt,worldName:null}});
  }
  res.json({session:session??{worldId:null,enteredAt:null,lastSavedAt:null,worldName:null}});
});
extendedRouter.post("/world-session/enter",(req,res)=>{
  const userId=authenticatedId(req);
  const parsed=z.object({worldId:z.string().min(1).max(80)}).safeParse(req.body);
  if(!parsed.success||!isWorldMember(parsed.data.worldId,userId)) return res.status(404).json({error:"World not found."});
  const previous=db.prepare("SELECT world_id AS worldId FROM user_world_sessions WHERE user_id=?").get(userId) as {worldId:string|null}|undefined;
  let previousSave=null;
  if(previous?.worldId&&previous.worldId!==parsed.data.worldId) previousSave=createWorldSavepoint(previous.worldId,userId);
  const stamp=now();
  db.prepare("INSERT INTO user_world_sessions (user_id,world_id,entered_at,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET world_id=excluded.world_id,entered_at=excluded.entered_at,updated_at=excluded.updated_at")
    .run(userId,parsed.data.worldId,stamp,stamp);
  const worldOwner=db.prepare("SELECT owner_id AS ownerId FROM worlds WHERE id=?").get(parsed.data.worldId) as {ownerId:string};
  const godfather=ensureGodfatherForWorld(worldOwner.ownerId,parsed.data.worldId);
  const conversationId=sendGodfatherIntro(userId,parsed.data.worldId,godfather);
  const world=db.prepare(`SELECT id,name,description,day_number AS dayNumber,"current_date" AS currentDate,"current_time" AS currentTime,paused FROM worlds WHERE id=?`).get(parsed.data.worldId);
  const characters=db.prepare("SELECT c.id,c.name,c.username,c.bio,c.avatar_url AS avatarUrl,wc.role FROM characters c JOIN world_characters wc ON wc.character_id=c.id WHERE wc.world_id=? ORDER BY CASE wc.role WHEN 'main' THEN 0 WHEN 'guide' THEN 1 ELSE 2 END,c.name")
    .all(parsed.data.worldId) as Array<{id:string;name:string;username:string;bio:string;avatarUrl:string|null;role:string}>;
  db.transaction(()=>{
    for(const character of characters){
      ensureCharacterSoul(parsed.data.worldId,character.id,worldOwner.ownerId);
      if(character.role==="main"){
        db.prepare("INSERT INTO profile_views (target_user_id,world_id,viewer_type,viewer_id,first_viewed_at,last_viewed_at) VALUES(?,?,'character',?,?,?) ON CONFLICT(target_user_id,world_id,viewer_type,viewer_id) DO UPDATE SET last_viewed_at=excluded.last_viewed_at")
          .run(userId,parsed.data.worldId,character.id,stamp,stamp);
      }
    }
  })();
  res.json({session:{worldId:parsed.data.worldId,enteredAt:stamp,lastSavedAt:null},world,characters,godfather:{id:godfather.id,username:godfather.username,conversationId},previousSave});
});
extendedRouter.post("/world-session/exit",(req,res)=>{
  const userId=authenticatedId(req);
  const session=db.prepare("SELECT world_id AS worldId FROM user_world_sessions WHERE user_id=?").get(userId) as {worldId:string|null}|undefined;
  if(!session?.worldId)return res.json({saved:true,worldId:null,savepoint:null});
  if(!isWorldMember(session.worldId,userId))return res.status(404).json({error:"World not found."});
  const savepoint=createWorldSavepoint(session.worldId,userId);
  const stamp=now();
  db.prepare("UPDATE user_world_sessions SET world_id=NULL,last_saved_at=?,updated_at=? WHERE user_id=?").run(stamp,stamp,userId);
  db.pragma("wal_checkpoint(FULL)");
  res.json({saved:true,worldId:session.worldId,savepoint});
});

extendedRouter.get("/world-invites",(req,res)=>{
  const userId=authenticatedId(req);
  const invites=db.prepare("SELECT i.id,i.world_id AS worldId,w.name AS worldName,u.username AS invitedBy,i.created_at AS createdAt FROM world_invites i JOIN worlds w ON w.id=i.world_id JOIN users u ON u.id=i.invited_by WHERE i.invited_user_id=? AND i.status='pending' ORDER BY i.created_at DESC").all(userId);
  res.json({invites});
});
extendedRouter.post("/worlds/:id/invites",(req,res)=>{
  const userId=authenticatedId(req);
  if(!isWorldOwner(req.params.id,userId)) return res.status(404).json({error:"World not found."});
  const parsed=z.object({username:z.string().trim().min(1).max(24)}).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Enter a username."});
  const invited=db.prepare("SELECT id FROM users WHERE username=? COLLATE NOCASE").get(parsed.data.username) as {id:string}|undefined;
  if(!invited) return res.status(404).json({error:"Account not found."});
  if(invited.id===userId) return res.status(400).json({error:"You already own this world."});
  if(isWorldMember(req.params.id,invited.id)) return res.status(409).json({error:"This account is already a member."});
  const id=newId();
  db.prepare("INSERT INTO world_invites (id,world_id,invited_by,invited_user_id,status,created_at) VALUES(?,?,?,?,'pending',?) ON CONFLICT(world_id,invited_user_id) DO UPDATE SET invited_by=excluded.invited_by,status='pending',created_at=excluded.created_at")
    .run(id,req.params.id,userId,invited.id,now());
  const saved=db.prepare("SELECT id FROM world_invites WHERE world_id=? AND invited_user_id=?").get(req.params.id,invited.id) as {id:string};
  db.prepare("INSERT INTO notifications (id,user_id,actor_type,actor_id,kind,entity_id,message,world_id,created_at) VALUES(?,?,'user',?,'world_invite',?,?,?,?)")
    .run(newId(),invited.id,userId,saved.id,"You were invited to join a world.",req.params.id,now());
  res.status(201).json({inviteId:saved.id});
});
extendedRouter.post("/world-invites/:id/respond",(req,res)=>{
  const userId=authenticatedId(req);
  const parsed=z.object({accept:z.boolean()}).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Choose accept or decline."});
  const invite=db.prepare("SELECT id,world_id AS worldId FROM world_invites WHERE id=? AND invited_user_id=? AND status='pending'").get(req.params.id,userId) as {id:string;worldId:string}|undefined;
  if(!invite) return res.status(404).json({error:"Invitation not found."});
  const stamp=now();
  db.transaction(()=>{
    db.prepare("UPDATE world_invites SET status=?,responded_at=? WHERE id=?").run(parsed.data.accept?"accepted":"declined",stamp,invite.id);
    if(parsed.data.accept) db.prepare("INSERT OR IGNORE INTO world_members (world_id,user_id,role,status,joined_at) VALUES(?,?,'member','active',?)").run(invite.worldId,userId,stamp);
  })();
  res.json({accepted:parsed.data.accept});
});

extendedRouter.get("/worlds/:id/activities",(req,res)=>{
  const userId=authenticatedId(req);
  if(!world404(req.params.id,userId)) return res.status(404).json({error:"World not found."});
  const activities=db.prepare("SELECT a.id,a.title,a.description,a.location,a.starts_at AS startsAt,a.status,a.outcome,a.created_at AS createdAt,(SELECT COUNT(*) FROM activity_participants p WHERE p.activity_id=a.id AND p.response='accepted') AS participantCount FROM activities a WHERE a.world_id=? ORDER BY a.created_at DESC LIMIT 100").all(req.params.id);
  res.json({activities});
});
extendedRouter.post("/worlds/:id/activities",(req,res)=>{
  const userId=authenticatedId(req);
  if(!world404(req.params.id,userId)) return res.status(404).json({error:"World not found."});
  const parsed=z.object({title:z.string().trim().min(2).max(100),description:z.string().max(1200).default(""),location:z.string().max(120).optional(),startsAt:z.string().datetime().optional(),characterIds:z.array(z.string()).max(12).default([])}).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Invalid activity details."});
  const id=newId(),stamp=now();
  const tx=db.transaction(()=>{
    db.prepare("INSERT INTO activities (id,world_id,created_by_type,created_by_id,title,description,location,starts_at,status,created_at,updated_at) VALUES(?,?,'user',?,?,?,?,?,'proposed',?,?)")
      .run(id,req.params.id,userId,parsed.data.title,parsed.data.description,parsed.data.location??null,parsed.data.startsAt??null,stamp,stamp);
    db.prepare("INSERT INTO activity_participants (activity_id,actor_type,actor_id,response,joined_at) VALUES(?,'user',?,'accepted',?)").run(id,userId,stamp);
    for(const characterId of parsed.data.characterIds){
      if(db.prepare("SELECT 1 FROM world_characters WHERE world_id=? AND character_id=?").get(req.params.id,characterId))
        db.prepare("INSERT OR IGNORE INTO activity_participants (activity_id,actor_type,actor_id,response,joined_at) VALUES(?,'character',?,'invited',?)").run(id,characterId,stamp);
    }
  });
  tx();
  res.status(201).json({id});
});
extendedRouter.post("/activities/:id/respond",(req,res)=>{
  const userId=authenticatedId(req);
  const parsed=z.object({response:z.enum(["accepted","declined"])}).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Choose accepted or declined."});
  const activity=db.prepare("SELECT world_id AS worldId FROM activities WHERE id=?").get(req.params.id) as {worldId:string}|undefined;
  if(!activity||!world404(activity.worldId,userId)) return res.status(404).json({error:"Activity not found."});
  db.prepare("UPDATE activity_participants SET response=? WHERE activity_id=? AND actor_type='user' AND actor_id=?").run(parsed.data.response,req.params.id,userId);
  res.json({response:parsed.data.response});
});
extendedRouter.post("/activities/:id/complete",(req,res)=>{
  const userId=authenticatedId(req);
  const parsed=z.object({outcome:z.string().trim().min(1).max(1000)}).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Describe the activity outcome."});
  const activity=db.prepare("SELECT world_id AS worldId FROM activities WHERE id=?").get(req.params.id) as {worldId:string}|undefined;
  if(!activity||!isWorldOwner(activity.worldId,userId)) return res.status(404).json({error:"Activity not found."});
  db.prepare("UPDATE activities SET status='completed',outcome=?,updated_at=? WHERE id=?").run(parsed.data.outcome,now(),req.params.id);
  awardExperience({actorType:"user",actorId:userId,worldId:activity.worldId,sourceType:"activity_completed",sourceId:req.params.id,amount:20});
  res.json({completed:true});
});

extendedRouter.get("/progression",(req,res)=>{
  const userId=authenticatedId(req);
  res.json({progression:getUserProgression(userId)});
});

extendedRouter.get("/worlds/:id/investigations",(req,res)=>{
  const userId=authenticatedId(req);
  if(!world404(req.params.id,userId)) return res.status(404).json({error:"World not found."});
  const rows=db.prepare("SELECT id,title,target_name AS targetName,target_profile AS targetProfile,status,suspicion,access_level AS accessLevel,created_at AS createdAt FROM fictional_investigations WHERE world_id=? AND owner_id=? ORDER BY created_at DESC").all(req.params.id,userId);
  res.json({investigations:rows});
});
extendedRouter.post("/worlds/:id/investigations",(req,res)=>{
  const userId=authenticatedId(req);
  if(!isWorldOwner(req.params.id,userId)) return res.status(404).json({error:"World not found."});
  const parsed=z.object({title:z.string().trim().min(2).max(100),targetName:z.string().trim().min(2).max(80),targetProfile:z.string().max(1000).default("")}).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Add a title and a fictional target name."});
  const id=newId(),stamp=now();
  db.prepare("INSERT INTO fictional_investigations (id,world_id,owner_id,title,target_name,target_profile,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(id,req.params.id,userId,parsed.data.title,parsed.data.targetName,parsed.data.targetProfile,stamp,stamp);
  const clues=[
    ["public_trace","Public signal","A fictional public profile mentions a recurring location and a time window.","Compare the time clues with the world timeline.",0,"north station"],
    ["social_link","Social connection","Two fictional accounts reference the same event using different names.","Look for the shared event rather than the usernames.",1,"winter festival"],
    ["final_phrase","Final phrase","A fictional message contains a phrase that links the earlier clues.","Combine the location and event clues to identify the phrase.",2,"blue lantern"]
  ] as const;
  const insert=db.prepare("INSERT INTO investigation_clues (id,investigation_id,clue_key,title,body,hint,unlock_level,created_at,solution) VALUES(?,?,?,?,?,?,?,?,?)");
  const updates:unknown[]=[];
  db.transaction(()=>{
    for(const [key,title,body,hint,level,solution] of clues){
      const clueId=newId();
      insert.run(clueId,id,key,title,body,hint,level,stamp,solution);
      db.prepare("INSERT INTO investigation_progress (investigation_id,clue_id,status) VALUES(?,?,'locked')").run(id,clueId);
      updates.push({id:clueId,title,body,unlockLevel:level});
    }
  })();
  res.status(201).json({id,clues:updates});
});
extendedRouter.get("/investigations/:id",(req,res)=>{
  const userId=authenticatedId(req);
  const inv=db.prepare("SELECT id,world_id AS worldId,title,target_name AS targetName,target_profile AS targetProfile,status,suspicion,access_level AS accessLevel FROM fictional_investigations WHERE id=? AND owner_id=?").get(req.params.id,userId) as {id:string;worldId:string;accessLevel:number}|undefined;
  if(!inv||!world404(inv.worldId,userId)) return res.status(404).json({error:"Investigation not found."});
  const clues=db.prepare("SELECT c.id,c.clue_key AS clueKey,c.title,c.body,c.hint,c.unlock_level AS unlockLevel,p.status,p.discovered_at AS discoveredAt FROM investigation_clues c JOIN investigation_progress p ON p.clue_id=c.id WHERE c.investigation_id=? AND c.unlock_level<=? ORDER BY c.unlock_level").all(inv.id,inv.accessLevel);
  res.json({investigation:inv,clues});
});
extendedRouter.post("/investigations/:id/clues/:clueId/solve",(req,res)=>{
  const userId=authenticatedId(req);
  const inv=db.prepare("SELECT id,world_id AS worldId,access_level AS accessLevel FROM fictional_investigations WHERE id=? AND owner_id=?").get(req.params.id,userId) as {id:string;worldId:string;accessLevel:number}|undefined;
  if(!inv||!world404(inv.worldId,userId)) return res.status(404).json({error:"Investigation not found."});
  const parsed=z.object({answer:z.string().trim().min(1).max(120)}).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Enter an answer."});
  const clue=db.prepare("SELECT id,unlock_level AS unlockLevel,solution FROM investigation_clues WHERE id=? AND investigation_id=?").get(req.params.clueId,inv.id) as {id:string;unlockLevel:number;solution:string}|undefined;
  if(!clue||clue.unlockLevel>inv.accessLevel) return res.status(404).json({error:"Clue not found."});
  if(parsed.data.answer.trim().toLowerCase()!==clue.solution.toLowerCase()) {
    db.prepare("UPDATE fictional_investigations SET suspicion=MIN(100,suspicion+5),updated_at=? WHERE id=?").run(now(),inv.id);
    return res.status(400).json({error:"That answer does not match the clue."});
  }
  const stamp=now();
  db.prepare("UPDATE investigation_progress SET status='discovered',discovered_at=? WHERE investigation_id=? AND clue_id=?").run(stamp,inv.id,clue.id);
  db.prepare("UPDATE fictional_investigations SET access_level=MAX(access_level,?),suspicion=MAX(0,suspicion-3),updated_at=? WHERE id=?").run(clue.unlockLevel+1,stamp,inv.id);
  awardExperience({actorType:"user",actorId:userId,worldId:inv.worldId,sourceType:"investigation_clue",sourceId:clue.id,amount:10});
  res.json({solved:true,unlockedLevel:clue.unlockLevel+1});
});

const uploadRoot=resolve(process.env.UPLOAD_DIR??"./uploads");
extendedRouter.post("/assets/upload",async(req,res)=>{
  const userId=authenticatedId(req);
  const parsed=z.object({
    mimeType:z.enum(["image/jpeg","image/png","image/webp"]),
    dataBase64:z.string().min(1).max(2800000),
    targetType:z.enum(["user","character","post","world-profile"]).default("user"),
    targetId:z.string().optional(),
    attribution:z.string().max(500).optional()
  }).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Upload a JPEG, PNG or WebP image under 2 MB."});
  if(parsed.data.targetType!=="user"&&!parsed.data.targetId)return res.status(400).json({error:"Choose content for this image."});
  if(parsed.data.targetType==="world-profile" && !isWorldMember(parsed.data.targetId!,userId))return res.status(404).json({error:"World not found."});
  if(parsed.data.targetType==="character"){
    const exists=db.prepare("SELECT 1 FROM characters WHERE id=? AND owner_id=?").get(parsed.data.targetId,userId);
    if(!exists)return res.status(404).json({error:"Character not found."});
  }
  if(parsed.data.targetType==="post"){
    const exists=db.prepare("SELECT 1 FROM posts WHERE id=? AND owner_id=?").get(parsed.data.targetId,userId);
    if(!exists)return res.status(404).json({error:"Post not found."});
  }
  const buffer=Buffer.from(parsed.data.dataBase64.replace(/^data:[^,]+,/,""),"base64");
  if(buffer.length<16||buffer.length>2*1024*1024)return res.status(413).json({error:"Image must be under 2 MB."});
  const isJpeg=buffer[0]===0xff&&buffer[1]===0xd8&&buffer[2]===0xff;
  const isPng=buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const isWebp=buffer.toString("ascii",0,4)==="RIFF"&&buffer.toString("ascii",8,12)==="WEBP";
  if((parsed.data.mimeType==="image/jpeg"&&!isJpeg)||(parsed.data.mimeType==="image/png"&&!isPng)||(parsed.data.mimeType==="image/webp"&&!isWebp))return res.status(400).json({error:"The file content does not match its declared image type."});
  const assetId=newId(),extension=parsed.data.mimeType==="image/jpeg"?".jpg":parsed.data.mimeType==="image/png"?".png":".webp";
  const filename=assetId+extension;
  await mkdir(uploadRoot,{recursive:true});
  await writeFile(resolve(uploadRoot,filename),buffer,{flag:"wx"});
  const stamp=now();
  const assetType=parsed.data.targetType==="post"?"post_image":"avatar";
  db.prepare("INSERT INTO assets (id,owner_id,asset_type,storage_key,mime_type,size_bytes,attribution,created_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(assetId,userId,assetType,filename,parsed.data.mimeType,buffer.length,parsed.data.attribution??null,stamp);
  const url="/uploads/"+filename;
  if(parsed.data.targetType==="user")db.prepare("UPDATE users SET avatar_url=?,updated_at=? WHERE id=?").run(url,stamp,userId);
  else if(parsed.data.targetType==="world-profile")db.prepare("UPDATE world_profiles SET avatar_url=?,updated_at=? WHERE world_id=? AND user_id=?").run(url,stamp,parsed.data.targetId,userId);
  else if(parsed.data.targetType==="character")db.prepare("UPDATE characters SET avatar_url=?,updated_at=? WHERE id=? AND owner_id=?").run(url,stamp,parsed.data.targetId,userId);
  else {
    const postInfo=db.prepare("SELECT world_id AS worldId FROM posts WHERE id=? AND owner_id=?").get(parsed.data.targetId,userId) as {worldId:string|null}|undefined;
    db.prepare("UPDATE posts SET media_url=?,media_kind='upload',image_prompt=NULL,updated_at=? WHERE id=? AND owner_id=?").run(url,stamp,parsed.data.targetId,userId);
    // The post event is deliberately deferred by POST /posts until its image is
    // stored. Queue it only now so the character perception worker cannot race
    // ahead and process the caption before the actual image is available.
    if(postInfo?.worldId) {
      const event=db.prepare("SELECT id FROM social_events WHERE event_type='post.created' AND entity_id=? ORDER BY created_at DESC LIMIT 1")
        .get(parsed.data.targetId) as {id:string}|undefined;
      if(event) enqueueJob("social_event",{eventId:event.id},"social-event:"+event.id);
    }
  }
  res.status(201).json({assetId,url,sizeBytes:buffer.length,assetType});
});
extendedRouter.delete("/assets/:id",async(req,res)=>{
  const userId=authenticatedId(req);
  const asset=db.prepare("SELECT storage_key AS storageKey FROM assets WHERE id=? AND owner_id=?").get(req.params.id,userId) as {storageKey:string}|undefined;
  if(!asset) return res.status(404).json({error:"Asset not found."});
  await unlink(resolve(uploadRoot,asset.storageKey)).catch(()=>undefined);
  db.prepare("DELETE FROM assets WHERE id=? AND owner_id=?").run(req.params.id,userId);
  db.prepare("UPDATE users SET avatar_url=NULL,updated_at=? WHERE id=? AND avatar_url=?").run(now(),userId,"/uploads/"+asset.storageKey);
  db.prepare("UPDATE world_profiles SET avatar_url=NULL,updated_at=? WHERE user_id=? AND avatar_url=?").run(now(),userId,"/uploads/"+asset.storageKey);
  db.prepare("UPDATE characters SET avatar_url=NULL,updated_at=? WHERE owner_id=? AND avatar_url=?").run(now(),userId,"/uploads/"+asset.storageKey);
  db.prepare("UPDATE posts SET media_url=NULL,updated_at=? WHERE owner_id=? AND media_url=?").run(now(),userId,"/uploads/"+asset.storageKey);
  res.json({deleted:true});
});

extendedRouter.get("/notifications/unread-count",(req,res)=>{
  const userId=authenticatedId(req);
  const count=(db.prepare("SELECT COUNT(*) AS count FROM notifications WHERE user_id=? AND read_at IS NULL").get(userId) as {count:number}).count;
  res.json({count});
});
extendedRouter.post("/notifications/read",(req,res)=>{
  const userId=authenticatedId(req);
  db.prepare("UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL").run(now(),userId);
  res.json({read:true});
});
function resetWorldProgress(worldId:string,userId:string) {
  const row=db.prepare("SELECT snapshot_json AS snapshot FROM world_initial_snapshots WHERE world_id=?").get(worldId) as {snapshot:string}|undefined;
  if(!row)throw new Error("This world has no initial snapshot yet and cannot be safely reset.");
  const snapshot=JSON.parse(row.snapshot) as {
    world:{name:string;description:string;scenario:string;currentDate:string;currentTime:string;dayNumber:number;paused:number;timeScale:number};
    characters:Array<{id:string;name:string;username:string;bio:string;avatarUrl:string|null;kind:string;personality:string;socialLinks?:string;role:string;localContext:string}>;
    relationships:Array<{characterId:string;targetId:string;friendship:number;trust:number;affection:number;attraction:number;respect:number;loyalty:number;rivalry:number;label:string}>;
    autonomy:Array<Record<string,unknown>>;
  };
  const characterIds=new Set(snapshot.characters.map(item=>item.id));
  const stamp=now();
  db.transaction(()=>{
    db.prepare("DELETE FROM posts WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM stories WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM conversations WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM social_events WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM character_memories WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM character_relationships WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM character_autonomy WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM character_observations WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM character_social_actions WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM character_souls WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM character_moderation WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM character_promotions WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM world_rumours WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM godfather_action_logs WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM profile_views WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM world_random_events WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM world_savepoints WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM activities WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM fictional_investigations WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM world_milestones WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM experience_transactions WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM character_progression WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM world_tick_records WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM character_posts WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM character_story_items WHERE world_id=?").run(worldId);
    db.prepare("DELETE FROM world_characters WHERE world_id=?").run(worldId);
    db.prepare('UPDATE worlds SET name=?,description=?,scenario_json=?,"current_date"=?,"current_time"=?,day_number=?,paused=?,time_scale=?,updated_at=? WHERE id=?')
      .run(snapshot.world.name,snapshot.world.description,snapshot.world.scenario,snapshot.world.currentDate,snapshot.world.currentTime,snapshot.world.dayNumber,snapshot.world.paused,snapshot.world.timeScale,stamp,worldId);
    const insertMember=db.prepare("INSERT INTO world_characters (world_id,character_id,role,local_context_json,joined_at) VALUES(?,?,?,?,?)");
    for(const character of snapshot.characters){
      if(!characterIds.has(character.id))continue;
      db.prepare("UPDATE characters SET name=?,username=?,bio=?,avatar_url=?,kind=?,personality_json=?,social_links_json=?,updated_at=? WHERE id=? AND owner_id=?")
        .run(character.name,character.username,character.bio,character.avatarUrl,character.kind,character.personality,character.socialLinks??"{}",stamp,character.id,userId);
      insertMember.run(worldId,character.id,character.role,character.localContext??"{}",stamp);
    }
    const insertRelation=db.prepare("INSERT INTO character_relationships (world_id,character_id,target_id,friendship,trust,affection,attraction,respect,loyalty,rivalry,label,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
    for(const relation of snapshot.relationships){
      insertRelation.run(worldId,relation.characterId,relation.targetId,relation.friendship,relation.trust,relation.affection,relation.attraction,relation.respect,relation.loyalty,relation.rivalry,relation.label,stamp);
    }
    const autonomyKeys=["sociability","initiative","posting_frequency","comment_frequency","messaging_frequency","group_participation","preferred_topics_json","quiet_start","quiet_end","last_proactive_at","enabled"];
    const insertAutonomy=db.prepare("INSERT OR REPLACE INTO character_autonomy (world_id,character_id,sociability,initiative,posting_frequency,comment_frequency,messaging_frequency,group_participation,preferred_topics_json,quiet_start,quiet_end,last_proactive_at,enabled,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    for(const item of snapshot.autonomy){
      if(!characterIds.has(String(item.character_id)))continue;
      insertAutonomy.run(worldId,String(item.character_id),...autonomyKeys.map(key=>item[key]??null),stamp);
    }
    const eventAt=new Date(Date.parse(snapshot.world.currentDate+"T"+snapshot.world.currentTime+":00.000Z")+8*3600000).toISOString().slice(0,16);
    db.prepare("INSERT INTO world_event_state (world_id,next_event_at,enabled,last_event_id,updated_at) VALUES(?,?,1,NULL,?) ON CONFLICT(world_id) DO UPDATE SET next_event_at=excluded.next_event_at,enabled=1,last_event_id=NULL,updated_at=excluded.updated_at")
      .run(worldId,eventAt,stamp);
  })();
  for(const character of snapshot.characters) {
    resetCharacterSoul(worldId,character.id,userId);
    if(character.role==="main"){
      const viewedAt=now();
      db.prepare("INSERT INTO profile_views (target_user_id,world_id,viewer_type,viewer_id,first_viewed_at,last_viewed_at) VALUES(?,?,'character',?,?,?) ON CONFLICT(target_user_id,world_id,viewer_type,viewer_id) DO UPDATE SET last_viewed_at=excluded.last_viewed_at")
        .run(userId,worldId,character.id,viewedAt,viewedAt);
    }
  }
  const godfather=ensureGodfatherForWorld(userId,worldId);
  const conversationId=sendGodfatherIntro(userId,worldId,godfather);
  return {worldId,characterCount:snapshot.characters.length,conversationId};
}

extendedRouter.patch("/worlds/:id",(req,res)=>{
  const userId=authenticatedId(req);
  if(!isWorldOwner(req.params.id,userId))return res.status(404).json({error:"World not found."});
  const parsed=z.object({
    name:z.string().trim().min(2).max(80).optional(),
    description:z.string().trim().max(5000).optional(),
    setting:z.string().max(200).optional(),
    genre:z.string().max(120).optional(),
    timePeriod:z.string().max(120).optional()
  }).refine(value=>Object.values(value).some(item=>item!==undefined)).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Add at least one valid world field."});
  const world=db.prepare("SELECT name,description,scenario_json AS scenario FROM worlds WHERE id=?").get(req.params.id) as {name:string;description:string;scenario:string};
  const scenario=JSON.parse(world.scenario) as Record<string,unknown>;
  if(parsed.data.setting!==undefined)scenario.setting=parsed.data.setting;
  if(parsed.data.genre!==undefined)scenario.genre=parsed.data.genre;
  if(parsed.data.timePeriod!==undefined)scenario.timePeriod=parsed.data.timePeriod;
  const name=parsed.data.name??world.name,description=parsed.data.description??world.description;
  scenario.name=name;scenario.description=description;
  db.prepare("UPDATE worlds SET name=?,description=?,scenario_json=?,updated_at=? WHERE id=?")
    .run(name,description,JSON.stringify(scenario),now(),req.params.id);
  res.json({world:{id:req.params.id,name,description,scenario}});
});
extendedRouter.delete("/worlds/:id",(req,res)=>{
  const userId=authenticatedId(req);
  if(!isWorldOwner(req.params.id,userId))return res.status(404).json({error:"World not found."});
  db.prepare("DELETE FROM worlds WHERE id=? AND owner_id=?").run(req.params.id,userId);
  db.pragma("wal_checkpoint(FULL)");
  res.json({deleted:true});
});
extendedRouter.post("/worlds/:id/reset",(req,res)=>{
  const userId=authenticatedId(req);
  if(!isWorldOwner(req.params.id,userId))return res.status(404).json({error:"World not found."});
  try{
    const result=resetWorldProgress(req.params.id,userId);
    db.pragma("wal_checkpoint(FULL)");
    res.json({reset:true,...result});
  }catch(error){res.status(400).json({error:error instanceof Error?error.message:"Could not reset the world."});}
});
extendedRouter.delete("/worlds/:id/characters/:characterId",(req,res)=>{
  const userId=authenticatedId(req);
  if(!isWorldOwner(req.params.id,userId))return res.status(404).json({error:"World not found."});
  const character=db.prepare("SELECT id,username FROM characters WHERE id=? AND owner_id=? AND EXISTS(SELECT 1 FROM world_characters WHERE world_id=? AND character_id=characters.id)")
    .get(req.params.characterId,userId,req.params.id) as {id:string;username:string}|undefined;
  if(!character)return res.status(404).json({error:"Character not found."});
  if(character.username.toLowerCase()==="godfather")return res.status(400).json({error:"Godfather cannot be removed from a world."});
  db.transaction(()=>{
    const postIds=db.prepare("SELECT id FROM posts WHERE world_id=? AND actor_type='character' AND actor_id=?").all(req.params.id,character.id) as Array<{id:string}>;
    for(const item of postIds)db.prepare("DELETE FROM posts WHERE id=?").run(item.id);
    db.prepare("DELETE FROM conversations WHERE world_id=? AND id IN (SELECT cm.conversation_id FROM conversation_members cm WHERE cm.actor_type='character' AND cm.actor_id=?)").run(req.params.id,character.id);
    db.prepare("DELETE FROM character_posts WHERE world_id=? AND character_id=?").run(req.params.id,character.id);
    db.prepare("DELETE FROM character_story_items WHERE world_id=? AND character_id=?").run(req.params.id,character.id);
    db.prepare("DELETE FROM character_post_comments WHERE post_id IN (SELECT id FROM character_posts WHERE world_id=? AND character_id=?)").run(req.params.id,character.id);
    db.prepare("DELETE FROM character_souls WHERE world_id=? AND character_id=?").run(req.params.id,character.id);
    db.prepare("DELETE FROM social_event_deliveries WHERE character_id=? AND event_id IN (SELECT id FROM social_events WHERE world_id=?)").run(character.id,req.params.id);
    db.prepare("DELETE FROM character_observations WHERE world_id=? AND character_id=?").run(req.params.id,character.id);
    db.prepare("DELETE FROM character_social_actions WHERE world_id=? AND character_id=?").run(req.params.id,character.id);
    db.prepare("DELETE FROM character_memories WHERE world_id=? AND character_id=?").run(req.params.id,character.id);
    db.prepare("DELETE FROM character_relationships WHERE world_id=? AND (character_id=? OR target_id=?)").run(req.params.id,character.id,"character:"+character.id);
    db.prepare("DELETE FROM character_autonomy WHERE world_id=? AND character_id=?").run(req.params.id,character.id);
    db.prepare("DELETE FROM character_moderation WHERE world_id=? AND character_id=?").run(req.params.id,character.id);
    db.prepare("DELETE FROM character_promotions WHERE world_id=? AND character_id=?").run(req.params.id,character.id);
    db.prepare("DELETE FROM profile_views WHERE world_id=? AND viewer_type='character' AND viewer_id=?").run(req.params.id,character.id);
    db.prepare("DELETE FROM world_characters WHERE world_id=? AND character_id=?").run(req.params.id,character.id);
  })();
  res.json({removed:true});
});
extendedRouter.post("/worlds/:id/characters/generate",async(req,res)=>{
  const userId=authenticatedId(req);
  if(!isWorldOwner(req.params.id,userId))return res.status(404).json({error:"World not found."});
  const parsed=z.object({prompt:z.string().trim().min(4).max(1200)}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Describe the character you want to add."});
  const world=db.prepare("SELECT name,description,scenario_json AS scenario FROM worlds WHERE id=?").get(req.params.id) as {name:string;description:string;scenario:string};
  try{
    const generated=await generateWithAI(userId,"personality_generation",[
      {role:"system",content:"Create one nuanced fictional social-media character. Return JSON only: {name,username,bio,personality,traits:[string]}. Make them distinct, socially plausible and internally consistent. Do not use real people's private data."},
      {role:"user",content:"World: "+world.name+"\nScenario: "+world.description+"\nWorld context: "+world.scenario.slice(0,2800)+"\nCharacter request: "+parsed.data.prompt}
    ],true);
    const clean=generated.content.trim().replace(/^[\x60]{3}(?:json)?\s*/i,"").replace(/\s*[\x60]{3}$/,"");
    const model=JSON.parse(clean.slice(clean.indexOf("{"),clean.lastIndexOf("}")+1)) as {name:string;username:string;bio:string;personality:string;traits:string[]};
    const name=model.name.trim().slice(0,80),username=model.username.trim().replace(/[^A-Za-z0-9_.]/g,"").slice(0,30).toLowerCase();
    if(!name||username.length<2)throw new Error("The model did not return a valid character identity.");
    if(db.prepare("SELECT 1 FROM characters WHERE owner_id=? AND lower(username)=lower(?)").get(userId,username))throw new Error("The generated username already exists. Try a more specific prompt.");
    const id=newId(),stamp=now(),personality=JSON.stringify({description:model.personality,traits:model.traits??[]});
    db.prepare("INSERT INTO characters (id,owner_id,name,username,bio,kind,personality_json,created_at,updated_at) VALUES(?,?,?,?,?,'original',?,?,?)")
      .run(id,userId,name,username,model.bio.slice(0,280),personality,stamp,stamp);
    db.prepare("INSERT INTO world_characters (world_id,character_id,role,local_context_json,joined_at) VALUES(?,?,'main',?,?)")
      .run(req.params.id,id,JSON.stringify({userPrompt:parsed.data.prompt}),stamp);
    db.prepare("INSERT INTO character_autonomy (world_id,character_id,updated_at) VALUES(?,?,?)").run(req.params.id,id,stamp);
    ensureCharacterSoul(req.params.id,id,userId);
    db.prepare("INSERT INTO profile_views (target_user_id,world_id,viewer_type,viewer_id,first_viewed_at,last_viewed_at) VALUES(?,?,'character',?,?,?) ON CONFLICT(target_user_id,world_id,viewer_type,viewer_id) DO UPDATE SET last_viewed_at=excluded.last_viewed_at")
      .run(userId,req.params.id,id,stamp,stamp);
    res.status(201).json({character:{id,name,username,bio:model.bio,personality:JSON.parse(personality),role:"main"}});
  }catch(error){res.status(400).json({error:error instanceof Error?error.message:"Character generation failed."});}
});

