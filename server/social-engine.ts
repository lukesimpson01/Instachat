import { z } from "zod";
import { readFile } from "node:fs/promises";
import { basename, resolve, sep } from "node:path";
import { db, newId, now } from "./db.js";
import { generateWithAI, ProviderError, type ChatContentPart } from "./ai.js";
import { storeMemory } from "./memory.js";
import { adjustRelationship } from "./relationships.js";
import { awardExperience } from "./progression.js";
import { enqueueJob } from "./queue.js";
import { searchMemories,buildMemoryContext } from "./memory.js";
import { readCharacterSoul,ensureCharacterSoul,promoteCharacter } from "./souls.js";
import { researchText,knowledgeContext } from "./knowledge.js";

const DecisionSchema=z.object({
  action:z.enum(["ignore","view","like","comment","share","dm"]),
  content:z.string().max(1000).optional().default(""),
  reason:z.string().max(400).default("")
});
type Decision=z.infer<typeof DecisionSchema>;

type SocialEvent={
  id:string;worldId:string;actorType:string;actorId:string;eventType:string;
  entityId:string|null;visibility:string;metadata:string;
};
type CharacterRow={
  id:string;ownerId:string;name:string;username:string;bio:string;
  personality:string;autonomy:string|null;relationship:number|null;sociability:number;role:string;moderation:string;worldId:string;
};

function wordSet(text:string) {
  return new Set((text.toLowerCase().match(/[a-z0-9']{3,}/g)??[]).slice(0,100));
}

async function readPostImageDataUrl(mediaUrl:string|null|undefined):Promise<string|null> {
  if(!mediaUrl) return null;
  const urlPath=mediaUrl.split(/[?#]/,1)[0];
  if(!urlPath.startsWith("/uploads/")) return null;
  const filename=basename(urlPath);
  if(!filename || !/\.(?:jpe?g|png|webp)$/i.test(filename)) return null;
  const root=resolve(process.env.UPLOAD_DIR??"./uploads");
  const imagePath=resolve(root,filename);
  if(!imagePath.startsWith(root+sep)) return null;
  const bytes=await readFile(imagePath);
  if(bytes.length<16 || bytes.length>2*1024*1024) return null;
  const extension=filename.toLowerCase().split(".").pop();
  const mime=extension==="jpg"||extension==="jpeg"?"image/jpeg":extension==="png"?"image/png":"image/webp";
  return "data:"+mime+";base64,"+bytes.toString("base64");
}

export function buildSocialDecisionContent(input:{
  event:Record<string,unknown>;
  attentionScore:number;
  relationshipWithAuthor:number|null;
  muted:boolean;
  imageDataUrl?:string|null;
  mockImagePrompt?:string|null;
  imageUnavailable?:boolean;
}):ChatContentPart[] {
  const safeEvent={...input.event};
  // Keep media out of the caption/event JSON. Attach it explicitly below so the
  // model can distinguish the post text from the actual or simulated visual.
  for(const key of ["mediaUrl","imagePrompt","postMediaUrl","postImagePrompt"]) delete safeEvent[key];
  const parts:ChatContentPart[]=[{
    type:"text",
    text:JSON.stringify({
      event:safeEvent,
      attentionScore:input.attentionScore,
      relationshipWithAuthor:input.relationshipWithAuthor,
      muted:input.muted
    })
  }];
  if(input.mockImagePrompt?.trim()) {
    parts.push({
      type:"text",
      text:"VISUAL ATTACHMENT — SIMULATED MOCK IMAGE (NOT THE CAPTION): The imagined picture shows: "+input.mockImagePrompt.trim().slice(0,1200)+". Treat this as the visual scene attached to the post. Interpret its subject, setting, objects, actions, composition and mood as visual context, separately from the author's caption. Respond naturally to what the described picture depicts; do not call it a prompt or claim to have inspected real pixels."
    });
  }
  if(input.imageDataUrl) {
    parts.push({type:"text",text:"REAL IMAGE ATTACHMENT: The original photo is attached next. Inspect the image itself and base visual observations on the actual pixels, not just the caption."});
    parts.push({type:"image_url",image_url:{url:input.imageDataUrl,detail:"high"}});
  } else if(input.imageUnavailable) {
    parts.push({type:"text",text:"IMAGE ATTACHMENT NOTICE: This post references an uploaded image, but the original file could not be loaded. Do not invent visual details or claim to have seen it."});
  }
  return parts;
}

function attentionScore(input:{
  character:CharacterRow;content:string;actorId:string;worldId:string;eventId:string;
}) {
  const traits=JSON.parse(input.character.personality||"{}") as {description?:string;traits?:string[]};
  const interests=JSON.parse(input.character.autonomy??"[]") as string[];
  const interestsText=[...(traits.traits??[]),...(interests??[]),traits.description??""].join(" ");
  const contentWords=wordSet(input.content);
  const interestWords=wordSet(interestsText);
  const overlap=[...contentWords].filter(word=>interestWords.has(word)).length;
  const interestMatch=Math.min(1,overlap/Math.max(2,Math.min(8,contentWords.size)));
  const mention=input.content.toLowerCase().includes("@"+input.character.username.toLowerCase())?1:0;
  const relationship=Math.min(1,(input.character.relationship??8)/100);
  const recent=(db.prepare("SELECT COUNT(*) AS count FROM character_observations WHERE character_id=? AND world_id=? AND created_at>datetime('now','-1 day')")
    .get(input.character.id,input.worldId) as {count:number}).count;
  const novelty=Math.max(.15,1-Math.min(.85,recent*.08));
  const sociability=Number(input.character.sociability??50)/100;
  return Math.min(1,mention*.42+interestMatch*.22+relationship*.18+novelty*.1+sociability*.08);
}

function getVisibleEvent(event:SocialEvent,worldOwnerId:string) {
  if(event.visibility==="private"||event.visibility==="hidden") return null;
  if(event.eventType==="post.created") {
    const post=db.prepare("SELECT id,owner_id AS ownerId,content,visibility,actor_type AS actorType,actor_id AS actorId,media_url AS mediaUrl,image_prompt AS imagePrompt FROM posts WHERE id=?")
      .get(event.entityId) as {id:string;ownerId:string;content:string;mediaUrl:string|null;imagePrompt:string|null;visibility:string;actorType:string;actorId:string|null}|undefined;
    if(!post||post.visibility==="private") return null;
    if(post.visibility==="followers"&&!db.prepare("SELECT 1 FROM follows WHERE follower_id=? AND following_id=?").get(worldOwnerId,post.ownerId)) return null;
    let viral=false;try{viral=Boolean((JSON.parse(event.metadata||"{}") as {viral?:boolean}).viral);}catch{}
    return {type:"post" as const,id:post.id,ownerId:post.ownerId,content:post.content,mediaUrl:post.mediaUrl,imagePrompt:post.imagePrompt,visibility:post.visibility,actorType:post.actorType,actorId:post.actorId??post.ownerId,viral};
  }
  if(event.eventType==="comment.created") {
    const comment=db.prepare("SELECT c.id,c.post_id AS postId,c.owner_id AS ownerId,c.parent_id AS parentId,c.actor_type AS actorType,c.actor_id AS actorId,c.content,p.content AS postContent,p.owner_id AS postOwner,p.actor_type AS postActorType,p.actor_id AS postActorId,p.visibility,p.media_url AS postMediaUrl,p.image_prompt AS postImagePrompt,pc.actor_type AS parentActorType,pc.actor_id AS parentActorId FROM comments c JOIN posts p ON p.id=c.post_id LEFT JOIN comments pc ON pc.id=c.parent_id WHERE c.id=?")
      .get(event.entityId) as {id:string;postId:string;ownerId:string;parentId:string|null;actorType:string;actorId:string|null;content:string;postContent:string;postOwner:string;postActorType:string;postActorId:string|null;visibility:string;postMediaUrl:string|null;postImagePrompt:string|null;parentActorType:string|null;parentActorId:string|null}|undefined;
    if(!comment||comment.visibility==="private") return null;
    if(comment.visibility==="followers"&&!db.prepare("SELECT 1 FROM follows WHERE follower_id=? AND following_id=?").get(worldOwnerId,comment.postOwner)) return null;
    return {type:"comment" as const,id:comment.id,postId:comment.postId,ownerId:comment.ownerId,postOwner:comment.postOwner,parentId:comment.parentId,parentActorType:comment.parentActorType,parentActorId:comment.parentActorId,postActorType:comment.postActorType,postActorId:comment.postActorId,visibility:comment.visibility,actorType:comment.actorType,actorId:comment.actorId??comment.ownerId,content:comment.content,postContent:comment.postContent,postMediaUrl:comment.postMediaUrl,postImagePrompt:comment.postImagePrompt};
  }
  if(event.eventType==="story.published") {
    const story=db.prepare("SELECT id,owner_id AS ownerId,world_id AS worldId,content,audience,expires_at AS expiresAt FROM stories WHERE id=?")
      .get(event.entityId) as {id:string;ownerId:string;worldId:string|null;content:string;audience:string;expiresAt:string}|undefined;
    if(!story||story.expiresAt<=now()||story.audience==="private") return null;
    if(story.audience==="followers"&&!db.prepare("SELECT 1 FROM follows WHERE follower_id=? AND following_id=?").get(worldOwnerId,story.ownerId)) return null;
    return {type:"story" as const,id:story.id,ownerId:story.ownerId,content:story.content};
  }
  return null;
}

function getAutonomy(worldId:string,characterId:string) {
  db.prepare(`INSERT OR IGNORE INTO character_autonomy
    (world_id,character_id,updated_at) VALUES(?,?,?)`).run(worldId,characterId,now());
  return db.prepare("SELECT * FROM character_autonomy WHERE world_id=? AND character_id=?")
    .get(worldId,characterId) as {
      sociability:number;initiative:number;posting_frequency:number;comment_frequency:number;
      messaging_frequency:number;group_participation:number;preferred_topics_json:string;
      quiet_start:string|null;quiet_end:string|null;last_proactive_at:string|null;enabled:number;
    };
}

function isQuiet(autonomy:ReturnType<typeof getAutonomy>) {
  if(!autonomy.quiet_start||!autonomy.quiet_end) return false;
  const time=new Date().toISOString().slice(11,16);
  return autonomy.quiet_start<=autonomy.quiet_end
    ? time>=autonomy.quiet_start&&time<autonomy.quiet_end
    : time>=autonomy.quiet_start||time<autonomy.quiet_end;
}

async function decide(character:CharacterRow,event:NonNullable<ReturnType<typeof getVisibleEvent>>,score:number) {
  const personality=JSON.parse(character.personality||"{}") as {description?:string;traits?:string[]};
  const soul=readCharacterSoul(character.worldId,character.id);
  const memories=searchMemories({characterId:character.id,worldId:character.worldId,query:event.content+" previous conversations relationships and promises",limit:7});
  const research=knowledgeContext(character.ownerId,event.content);
  const mediaUrl=event.type==="post"?event.mediaUrl:event.type==="comment"?event.postMediaUrl:null;
  const mockImagePrompt=event.type==="post"?event.imagePrompt:event.type==="comment"?event.postImagePrompt:null;
  let imageDataUrl:string|null=null;
  let imageUnavailable=false;
  if(mediaUrl) {
    try { imageDataUrl=await readPostImageDataUrl(mediaUrl); imageUnavailable=!imageDataUrl; }
    catch(error) { imageUnavailable=true; console.warn("[instachat] Could not load an uploaded post image for character perception:",error instanceof Error?error.message:"unknown error"); }
  }
  const eventForModel=event as unknown as Record<string,unknown>;
  const visualContent=buildSocialDecisionContent({
    event:eventForModel,
    attentionScore:score,
    relationshipWithAuthor:character.relationship,
    muted:character.moderation==="muted",
    imageDataUrl,
    mockImagePrompt,
    imageUnavailable
  });
  const response=await generateWithAI(character.ownerId,"social_decision",[
    {role:"system",content:[
      "You are a social perception and action decision engine for one fictional character.",
      "Select one permitted action based on personality, lived experience, interests, relationships and context.",
      "Be selective. Silence and ignoring a post are normal. Do not make every character react.",
      "Carry memories across posts, stories, comments and DMs. Preserve feelings, grudges, promises and unresolved arguments.",
      "Never quote private messages in public. Use private experiences only to inform your attitude and tone.",
      "Never claim an action happened; return a decision only. The visible event has already passed privacy filtering.",
      "Return JSON {action:'ignore'|'view'|'like'|'comment'|'share'|'dm',content:string,reason:string}.",
      "Comments can be replies to an existing comment. Keep comments natural, concise and relevant.",
      "If muted, only choose dm or ignore; do not like, comment, share or post publicly.",
      "Viral posts are a strong social signal, but each character still has an individual opinion.",
      "IMPORTANT VISUAL RULE: An actual image_url attachment is a picture you can inspect; analyse what is truly visible. A SIMULATED MOCK IMAGE attachment is a described imagined scene, separate from the caption; respond as if that scene is the post's visual content, but do not invent extra specifics beyond its description.",
      "Character: "+character.name+" (@"+character.username+"). Role: "+character.role+".",
      "Personality: "+(personality.description??"")+" Traits: "+(personality.traits??[]).join(", "),
      soul?"CHARACTER SOUL.md — persistent identity and continuity:\n"+soul:"",
      memories.length?"Relevant memories across my social life:\n"+buildMemoryContext(memories):"",
      research?"PRIVATE KNOWLEDGE DICTIONARY — background context only:\n"+research:""
    ].filter(Boolean).join("\n\n")},
    {role:"user",content:visualContent}
  ],true);
  const raw=response.content.trim().replace(/^[\x60]{3}(?:json)?\\s*/i,"").replace(/\\s*[\x60]{3}$/,"");
  const first=raw.indexOf("{"),last=raw.lastIndexOf("}");
  if(first<0||last<=first) throw new Error("Character decision returned invalid structured output.");
  return DecisionSchema.parse(JSON.parse(raw.slice(first,last+1)));
}
function createCharacterDM(character:CharacterRow,worldId:string,ownerId:string,content:string,source?:{actorType:string;actorId:string;postId?:string;visibility?:string}) {
  const otherCharacter=source?.actorType==="character"&&source.actorId!==character.id?source.actorId:null;
  const existing=otherCharacter
    ? db.prepare(`SELECT c.id FROM conversations c
        JOIN conversation_members u ON u.conversation_id=c.id AND u.actor_type='user' AND u.actor_id=?
        JOIN conversation_members a ON a.conversation_id=c.id AND a.actor_type='character' AND a.actor_id=?
        JOIN conversation_members b ON b.conversation_id=c.id AND b.actor_type='character' AND b.actor_id=?
        WHERE c.world_id=? AND c.kind='direct' LIMIT 1`).get(ownerId,character.id,otherCharacter,worldId) as {id:string}|undefined
    : db.prepare(`SELECT c.id FROM conversations c
        JOIN conversation_members u ON u.conversation_id=c.id AND u.actor_type='user' AND u.actor_id=?
        JOIN conversation_members ch ON ch.conversation_id=c.id AND ch.actor_type='character' AND ch.actor_id=?
        WHERE c.world_id=? AND c.kind='direct' LIMIT 1`).get(ownerId,character.id,worldId) as {id:string}|undefined;
  const conversationId=existing?.id??newId(),stamp=now();
  if(!existing) db.transaction(()=>{
    db.prepare("INSERT INTO conversations (id,world_id,title,kind,created_at,updated_at) VALUES(?,?,?,'direct',?,?)")
      .run(conversationId,worldId,otherCharacter?"Character conversation":"Conversation with "+character.name,stamp,stamp);
    db.prepare("INSERT INTO conversation_members (conversation_id,actor_type,actor_id,joined_at) VALUES(?,'user',?,?)").run(conversationId,ownerId,stamp);
    db.prepare("INSERT INTO conversation_members (conversation_id,actor_type,actor_id,joined_at) VALUES(?,'character',?,?)").run(conversationId,character.id,stamp);
    if(otherCharacter) db.prepare("INSERT INTO conversation_members (conversation_id,actor_type,actor_id,joined_at) VALUES(?,'character',?,?)").run(conversationId,otherCharacter,stamp);
  })();
  const messageId=newId();
  db.prepare("INSERT INTO messages (id,conversation_id,sender_type,sender_id,content,shared_type,shared_id,created_at) VALUES(?,?,'character',?,? ,?,?,?)")
    .run(messageId,conversationId,character.id,content,source?.postId?"post":null,source?.postId??null,stamp);
  if(source?.postId){
    db.prepare("INSERT INTO shared_content_references (id,conversation_id,message_id,content_type,content_id,world_id,visibility,created_by_type,created_by_id,created_at) VALUES(?,?,?,'post',?,?,?,'character',?,?)")
      .run(newId(),conversationId,messageId,source.postId,worldId,source.visibility??"public",character.id,stamp);
  }
  db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(stamp,conversationId);
  db.prepare("INSERT INTO notifications (id,user_id,actor_type,actor_id,kind,entity_id,message,world_id,created_at) VALUES(?,?,'character',?,'character_dm',?,?,?,?)")
    .run(newId(),ownerId,character.id,messageId,character.name+" sent you a message.",worldId,stamp);
  storeMemory({
    characterId:character.id,worldId,summary:"I sent a message to "+(otherCharacter??"the user")+": "+content.slice(0,180),
    memoryType:"private_conversation",sourceType:"social_event",sourceId:messageId,importance:.42,emotionalWeight:.18,
    privacyScope:"conversation",scopeId:conversationId,peopleInvolved:otherCharacter?[otherCharacter]:[]
  });
  adjustRelationship({worldId,characterId:character.id,targetId:otherCharacter?"character:"+otherCharacter:"user:"+ownerId,friendship:.7,trust:.35});
}

function executeDecision(event:SocialEvent,character:CharacterRow,visible:NonNullable<ReturnType<typeof getVisibleEvent>>,decision:Decision) {
  const stamp=now();
  const key="social:"+event.id+":"+character.id;
  if(db.prepare("SELECT 1 FROM character_social_actions WHERE idempotency_key=?").get(key)) return;
  const autonomy=getAutonomy(event.worldId,character.id);
  const moderation=db.prepare("SELECT status FROM character_moderation WHERE world_id=? AND character_id=?").get(event.worldId,character.id) as {status:string}|undefined;
  let action=decision.action;
  if(moderation?.status==="muted"&&action!=="dm"&&action!=="ignore") action="ignore";
  if(isQuiet(autonomy)&&action==="dm") action="ignore";
  const source=visible.type==="post"
    ?{actorType:visible.actorType,actorId:visible.actorId,postId:visible.id,visibility:visible.visibility}
    :visible.type==="comment"
      ?{actorType:visible.actorType,actorId:visible.actorId,postId:visible.postId,visibility:visible.visibility}
      :undefined;
  let chainedEvent:string|null=null;
  db.transaction(()=>{
    db.prepare("INSERT INTO character_social_actions (id,event_id,world_id,character_id,action_type,target_type,target_id,content,idempotency_key,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run(newId(),event.id,event.worldId,character.id,action,visible.type,visible.id,decision.content,key,stamp);
    db.prepare("INSERT OR REPLACE INTO character_observations (id,event_id,character_id,world_id,attention_score,action_taken,created_at) VALUES(?,?,?,?,?,?,?)")
      .run(newId(),event.id,character.id,event.worldId,0,action,stamp);

    if(action==="view"&&visible.type==="post") {
      db.prepare("INSERT OR IGNORE INTO post_views (post_id,viewer_type,viewer_id,viewed_at) VALUES(?,'character',?,?)")
        .run(visible.id,character.id,stamp);
      storeMemory({characterId:character.id,worldId:event.worldId,summary:"I viewed a post by "+(visible.actorType==="character"?"@"+visible.actorId:"the user")+": "+visible.content.slice(0,180),memoryType:"post_view",sourceType:"post",sourceId:visible.id,importance:.2,privacyScope:"world"});
    } else if(action==="view"&&visible.type==="story") {
      db.prepare("INSERT OR IGNORE INTO story_views (story_id,viewer_type,viewer_id,viewed_at) VALUES(?,'character',?,?)")
        .run(visible.id,character.id,stamp);
      storeMemory({characterId:character.id,worldId:event.worldId,summary:"I viewed a story by "+visible.ownerId+": "+visible.content.slice(0,180),memoryType:"story_view",sourceType:"story",sourceId:visible.id,importance:.18,privacyScope:"world"});
    } else if(action==="like"&&visible.type==="post") {
      db.prepare("INSERT OR IGNORE INTO character_likes (post_id,character_id,created_at) VALUES(?,?,?)").run(visible.id,character.id,stamp);
      storeMemory({characterId:character.id,worldId:event.worldId,summary:"I liked a post by "+(visible.actorType==="character"?"@"+visible.actorId:"the user")+": "+visible.content.slice(0,180),memoryType:"liked_post",sourceType:"post",sourceId:visible.id,importance:.28,privacyScope:"world"});
      db.prepare("INSERT INTO notifications (id,user_id,actor_type,actor_id,kind,entity_id,message,world_id,created_at) VALUES(?,?,'character',?,'post_like',?,?,?,?)")
        .run(newId(),visible.ownerId,character.id,visible.id,character.name+" liked your post.",event.worldId,stamp);
    } else if(action==="like"&&visible.type==="comment") {
      db.prepare("INSERT OR IGNORE INTO character_comment_likes (comment_id,character_id,created_at) VALUES(?,?,?)").run(visible.id,character.id,stamp);
      storeMemory({characterId:character.id,worldId:event.worldId,summary:"I liked a comment by "+(visible.actorType==="character"?"@"+visible.actorId:"the user")+": "+visible.content.slice(0,180),memoryType:"liked_comment",sourceType:"comment",sourceId:visible.id,importance:.2,privacyScope:"world"});
    } else if(action==="like"&&visible.type==="story") {
      db.prepare("INSERT OR REPLACE INTO story_reactions (story_id,actor_type,actor_id,reaction,created_at) VALUES(?,'character',?,'like',?)")
        .run(visible.id,character.id,stamp);
      storeMemory({characterId:character.id,worldId:event.worldId,summary:"I reacted to a story by "+visible.ownerId+": "+visible.content.slice(0,180),memoryType:"story_reaction",sourceType:"story",sourceId:visible.id,importance:.22,privacyScope:"world"});
    } else if(action==="comment"&&visible.type==="post"&&decision.content.trim()) {
      const commentId=newId();
      db.prepare("INSERT INTO comments (id,post_id,owner_id,parent_id,content,created_at,actor_type,actor_id) VALUES(?,?,?,NULL,?,?,'character',?)")
        .run(commentId,visible.id,character.ownerId,decision.content.trim().slice(0,1000),stamp,character.id);
      db.prepare("INSERT INTO notifications (id,user_id,actor_type,actor_id,kind,entity_id,message,world_id,created_at) VALUES(?,?,'character',?,'post_comment',?,?,?,?)")
        .run(newId(),visible.ownerId,character.id,commentId,character.name+" commented on your post.",event.worldId,stamp);
      storeMemory({characterId:character.id,worldId:event.worldId,summary:"I commented on a post: "+decision.content.slice(0,180),memoryType:"comment",sourceType:"comment",sourceId:commentId,importance:.42,privacyScope:"world"});
      adjustRelationship({worldId:event.worldId,characterId:character.id,targetId:visible.actorType==="character"?"character:"+visible.actorId:"user:"+visible.ownerId,friendship:.6,respect:.3});
      chainedEvent=newId();
      db.prepare("INSERT INTO social_events (id,world_id,actor_type,actor_id,event_type,entity_id,visibility,metadata_json,created_at) VALUES(?,?,'character',?,'comment.created',?,'public','{}',?)")
        .run(chainedEvent,event.worldId,character.id,commentId,stamp);
    } else if(action==="comment"&&visible.type==="comment"&&decision.content.trim()) {
      const commentId=newId(),parentId=visible.id;
      db.prepare("INSERT INTO comments (id,post_id,owner_id,parent_id,content,created_at,actor_type,actor_id) VALUES(?,?,?,?,?,?,'character',?)")
        .run(commentId,visible.postId,character.ownerId,parentId,decision.content.trim().slice(0,1000),stamp,character.id);
      if(visible.actorType==="user"&&visible.actorId!==character.ownerId){
        db.prepare("INSERT INTO notifications (id,user_id,actor_type,actor_id,kind,entity_id,message,world_id,created_at) VALUES(?,?,'character',?,'post_comment',?,?,?,?)")
          .run(newId(),visible.actorId,character.id,commentId,character.name+" replied to your comment.",event.worldId,stamp);
      }
      storeMemory({characterId:character.id,worldId:event.worldId,summary:"I replied to a comment: "+decision.content.slice(0,180),memoryType:"comment_reply",sourceType:"comment",sourceId:commentId,importance:.55,privacyScope:"world",peopleInvolved:[visible.actorId]});
      adjustRelationship({worldId:event.worldId,characterId:character.id,targetId:visible.actorType==="character"?"character:"+visible.actorId:"user:"+visible.actorId,friendship:.2,respect:.25});
      chainedEvent=newId();
      db.prepare("INSERT INTO social_events (id,world_id,actor_type,actor_id,event_type,entity_id,visibility,metadata_json,created_at) VALUES(?,?,'character',?,'comment.created',?,'public','{}',?)")
        .run(chainedEvent,event.worldId,character.id,commentId,stamp);
    } else if(action==="comment"&&visible.type==="story"&&decision.content.trim()) {
      createCharacterDM(character,event.worldId,visible.ownerId,"About your story: "+decision.content.trim().slice(0,800));
      db.prepare("INSERT OR REPLACE INTO story_reactions (story_id,actor_type,actor_id,reaction,created_at) VALUES(?,'character',?,'reply',?)")
        .run(visible.id,character.id,stamp);
    } else if(action==="dm"&&decision.content.trim()) {
      createCharacterDM(character,event.worldId,visible.ownerId,decision.content.trim().slice(0,1000),source);
      db.prepare("UPDATE character_autonomy SET last_proactive_at=?,updated_at=? WHERE world_id=? AND character_id=?")
        .run(stamp,stamp,event.worldId,character.id);
    } else if(action==="share"&&visible.type==="post") {
      const sharedPostId=newId(),sharedContent="↗ "+visible.content.slice(0,360);
      db.prepare("INSERT INTO posts (id,owner_id,world_id,content,visibility,created_at,updated_at,actor_type,actor_id) VALUES(?,?,?,?,'public',?,?,'character',?)")
        .run(sharedPostId,character.ownerId,event.worldId,sharedContent,stamp,stamp,character.id);
      chainedEvent=newId();
      db.prepare("INSERT INTO social_events (id,world_id,actor_type,actor_id,event_type,entity_id,visibility,metadata_json,created_at) VALUES(?,?,'character',?,'post.created',?,'public','{}',?)")
        .run(chainedEvent,event.worldId,character.id,sharedPostId,stamp);
      storeMemory({characterId:character.id,worldId:event.worldId,summary:"I shared a post: "+sharedContent.slice(0,180),memoryType:"shared_experience",sourceType:"post",sourceId:sharedPostId,importance:.38,privacyScope:"world"});
    } else if(action==="share") {
      storeMemory({characterId:character.id,worldId:event.worldId,summary:"I shared a "+visible.type+" about: "+visible.content.slice(0,180),memoryType:"shared_experience",sourceType:visible.type,sourceId:visible.id,importance:.38,privacyScope:"world"});
    }
    if(action!=="ignore"&&action!=="view") awardExperience({actorType:"character",actorId:character.id,worldId:event.worldId,sourceType:"social_action",sourceId:event.id+":"+character.id,amount:2});
  })();
  db.prepare("UPDATE social_event_deliveries SET status='completed',decision_json=?,error=NULL,updated_at=? WHERE event_id=? AND character_id=?")
    .run(JSON.stringify({...decision,action}),stamp,event.id,character.id);
  if(chainedEvent) enqueueJob("social_event",{eventId:chainedEvent},"social-event:"+chainedEvent);
}

export async function processSocialEvent(eventId:string) {
  const event=db.prepare("SELECT id,world_id AS worldId,actor_type AS actorType,actor_id AS actorId,event_type AS eventType,entity_id AS entityId,visibility,metadata_json AS metadata FROM social_events WHERE id=?")
    .get(eventId) as SocialEvent|undefined;
  if(!event||!event.worldId||!["user","character"].includes(event.actorType)||!["post.created","comment.created","story.published"].includes(event.eventType)) return;
  const world=db.prepare("SELECT owner_id AS ownerId FROM worlds WHERE id=?").get(event.worldId) as {ownerId:string}|undefined;
  if(!world) return;
  const visible=getVisibleEvent(event,world.ownerId);
  if(!visible) {
    db.prepare("UPDATE social_events SET processing_status='blocked',processed_at=? WHERE id=?").run(now(),event.id);
    return;
  }
  if(event.actorType==="user") {
    await researchText(world.ownerId,visible.content);
    const implicated=new Set<string>();
    if(visible.type==="comment"){
      if(visible.postActorType==="character"&&visible.postActorId)implicated.add(visible.postActorId);
      if(visible.parentActorType==="character"&&visible.parentActorId)implicated.add(visible.parentActorId);
    }
    const handles=[...visible.content.matchAll(/@([A-Za-z0-9_.]{2,30})/g)].map(match=>match[1].toLowerCase());
    for(const handle of handles){
      const match=db.prepare("SELECT c.id FROM characters c JOIN world_characters wc ON wc.character_id=c.id WHERE wc.world_id=? AND lower(c.username)=lower(?)")
        .get(event.worldId,handle) as {id:string}|undefined;
      if(match)implicated.add(match.id);
    }
    for(const characterId of implicated){
      promoteCharacter(event.worldId,characterId,world.ownerId,"was directly engaged by the user in a public conversation");
      db.prepare("INSERT INTO profile_views (target_user_id,world_id,viewer_type,viewer_id,first_viewed_at,last_viewed_at) VALUES(?,?,'character',?,?,?) ON CONFLICT(target_user_id,world_id,viewer_type,viewer_id) DO UPDATE SET last_viewed_at=excluded.last_viewed_at")
        .run(world.ownerId,event.worldId,characterId,now(),now());
    }
  }
  const characters=db.prepare(`SELECT c.id,w.owner_id AS ownerId,wc.world_id AS worldId,wc.role,c.name,c.username,c.bio,
    c.personality_json AS personality,a.preferred_topics_json AS autonomy,
    COALESCE(a.sociability,50) AS sociability,r.friendship AS relationship,
    COALESCE(m.status,'active') AS moderation
    FROM world_characters wc JOIN characters c ON c.id=wc.character_id
    JOIN worlds w ON w.id=wc.world_id
    LEFT JOIN character_autonomy a ON a.world_id=wc.world_id AND a.character_id=wc.character_id
    LEFT JOIN character_moderation m ON m.world_id=wc.world_id AND m.character_id=wc.character_id
    LEFT JOIN character_relationships r ON r.world_id=wc.world_id AND r.character_id=c.id AND r.target_id=?
    WHERE wc.world_id=?
    ORDER BY CASE wc.role WHEN 'main' THEN 0 WHEN 'guide' THEN 1 ELSE 2 END,COALESCE(a.initiative,45) DESC LIMIT 48`)
    .all((event.actorType==="character"?"character:":"user:")+event.actorId,event.worldId) as CharacterRow[];
  for(const character of characters) ensureCharacterSoul(event.worldId,character.id,world.ownerId);
  const profileTarget=visible.type==="comment"?visible.postOwner:visible.ownerId;
  const eligible=event.actorType==="character"?characters.filter(item=>item.id!==event.actorId):characters.filter(item=>
    Boolean(db.prepare("SELECT 1 FROM profile_views WHERE target_user_id=? AND world_id=? AND viewer_type='character' AND viewer_id=?")
      .get(profileTarget,event.worldId,item.id))
  );
  for(const character of eligible) {
    const autonomy=getAutonomy(event.worldId,character.id);
    const existing=db.prepare("SELECT status FROM social_event_deliveries WHERE event_id=? AND character_id=?").get(event.id,character.id) as {status:string}|undefined;
    if(existing?.status==="completed"||existing?.status==="ignored") continue;
    db.prepare("INSERT OR IGNORE INTO social_event_deliveries (event_id,character_id,status,attention_score,created_at,updated_at) VALUES(?,?,'pending',0,?,?)")
      .run(event.id,character.id,now(),now());
    if(!autonomy.enabled||isQuiet(autonomy)) {
      db.prepare("UPDATE social_event_deliveries SET status='ignored',updated_at=? WHERE event_id=? AND character_id=?").run(now(),event.id,character.id);
      continue;
    }
    const perceptionText=visible.type==="post"
      ? visible.content+" "+(visible.imagePrompt??"")
      : visible.type==="comment"
        ? visible.content+" "+visible.postContent+" "+(visible.postImagePrompt??"")
        : visible.content;
    const baseScore=attentionScore({character,content:perceptionText,actorId:event.actorId,worldId:event.worldId,eventId:event.id});
    const hasVisualAttachment=(visible.type==="post"&&(Boolean(visible.mediaUrl)||Boolean(visible.imagePrompt)))
      ||(visible.type==="comment"&&(Boolean(visible.postMediaUrl)||Boolean(visible.postImagePrompt)));
    const score=Math.min(1,baseScore+(hasVisualAttachment?0.1:0)+("viral" in visible && visible.viral ? 0.32 : 0));
    db.prepare("UPDATE social_event_deliveries SET attention_score=?,updated_at=? WHERE event_id=? AND character_id=?").run(score,now(),event.id,character.id);
    if(score<.18) {
      db.prepare("UPDATE social_event_deliveries SET status='ignored',updated_at=? WHERE event_id=? AND character_id=?").run(now(),event.id,character.id);
      db.prepare("INSERT OR REPLACE INTO character_observations (id,event_id,character_id,world_id,attention_score,action_taken,created_at) VALUES(?,?,?,?,?,'ignore',?)")
        .run(newId(),event.id,character.id,event.worldId,score,now());
      continue;
    }
    try {
      db.prepare("UPDATE social_event_deliveries SET status='running',updated_at=? WHERE event_id=? AND character_id=?").run(now(),event.id,character.id);
      const decision=await decide(character,visible,score);
      if(decision.action==="comment"&&!decision.content.trim()) decision.action="ignore";
      if(decision.action==="dm"&&!decision.content.trim()) decision.action="ignore";
      executeDecision(event,character,visible,decision);
    } catch(error) {
      const reason=error instanceof ProviderError&&error.code==="PROVIDER_NOT_CONFIGURED"?"AI provider is not configured.":error instanceof Error?error.message:"Decision failed.";
      db.prepare("UPDATE social_event_deliveries SET status='failed',error=?,updated_at=? WHERE event_id=? AND character_id=?")
        .run(reason.slice(0,400),now(),event.id,character.id);
      if(error instanceof ProviderError&&error.code==="PROVIDER_NOT_CONFIGURED") {
        db.prepare("UPDATE social_events SET processing_status='blocked' WHERE id=?").run(event.id);
        return;
      }
      throw error;
    }
  }
  db.prepare("UPDATE social_events SET processing_status='completed',processed_at=? WHERE id=?").run(now(),event.id);
}
