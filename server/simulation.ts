import { db,newId,now } from "./db.js";
import { generateWithAI } from "./ai.js";
import { enqueueJob } from "./queue.js";
import { storeMemory,searchMemories,buildMemoryContext } from "./memory.js";
import { awardExperience } from "./progression.js";
import { runRandomWorldEvent } from "./random-events.js";
import { readCharacterSoul } from "./souls.js";

type WorldCharacter={
  id:string;name:string;username:string;bio:string;personality:string;
  sociability:number;initiative:number;postingFrequency:number;messagingFrequency:number;moderation?:string;role?:string;
  preferredTopics:string;lastPostAt:string|null;lastProactiveAt:string|null;enabled:number;
};

function elapsedHours(value:string|null) {
  return value?Math.max(0,(Date.now()-new Date(value).getTime())/3600000):Infinity;
}
function postingInterval(frequency:number,globalFrequency:string) {
  const base=Math.max(2,12-(frequency/100)*9);
  const multiplier=globalFrequency==="rare"?2.5:globalFrequency==="low"?1.7:globalFrequency==="high"?.55:1;
  return base*multiplier;
}
function messagingInterval(frequency:number,globalFrequency:string) {
  const base=Math.max(12,72-(frequency/100)*48);
  const multiplier=globalFrequency==="rare"?2.5:globalFrequency==="low"?1.7:globalFrequency==="high"?.6:1;
  return base*multiplier;
}
function isWithinQuietHours(start:string|null,end:string|null) {
  if(!start||!end) return false;
  const nowTime=new Date().toISOString().slice(11,16);
  return start<=end?nowTime>=start&&nowTime<end:nowTime>=start||nowTime<end;
}

async function createAutonomousPost(input:{
  ownerId:string;worldId:string;character:WorldCharacter;worldName:string;worldDescription:string;
}) {
  const personality=JSON.parse(input.character.personality||"{}") as {description?:string;traits?:string[]};
  const topics=JSON.parse(input.character.preferredTopics||"[]") as string[];
  const memories=searchMemories({
    characterId:input.character.id,worldId:input.worldId,query:"recent interests plans shared experiences",limit:5
  });
  const soul=readCharacterSoul(input.worldId,input.character.id);
  const response=await generateWithAI(input.ownerId,"post",[
    {role:"system",content:[
      "Write one short, natural social feed post for a fictional character in InstaChat.",
      "Do not sound like an assistant. Do not mention being an AI.",
      "Use this character's personal voice and interests. Vary topics and formats; no generic greetings.",
      "Do not reveal private conversations or private memories. Only use the supplied world-safe memory notes.",
      "Return only the post text, under 260 characters.",
      "Character: "+input.character.name+" (@"+input.character.username+").",
      "Bio: "+input.character.bio,
      "Personality: "+(personality.description??"")+"; traits: "+(personality.traits??[]).join(", "),
      "Interests: "+topics.join(", "),
      "World: "+input.worldName+" — "+input.worldDescription.slice(0,500),
      "Relevant world memories: "+buildMemoryContext(memories),
      "Persistent character soul.md: "+soul.slice(0,3000)
    ].join("\\n")},
    {role:"user",content:"Write a post this character would genuinely choose to publish today."}
  ]);
  const content=response.content.trim().replace(/^["']|["']$/g,"").slice(0,400);
  if(content.length<3) return false;
  const id=newId(),stamp=now();
  db.transaction(()=>{
    db.prepare("INSERT INTO posts (id,owner_id,world_id,content,visibility,created_at,updated_at,actor_type,actor_id) VALUES(?,?,?,?,'public',?,?,'character',?)")
      .run(id,input.ownerId,input.worldId,content,stamp,stamp,input.character.id);
    db.prepare("UPDATE character_autonomy SET last_post_at=?,updated_at=? WHERE world_id=? AND character_id=?")
      .run(stamp,stamp,input.worldId,input.character.id);
    db.prepare("INSERT INTO character_social_actions (id,event_id,world_id,character_id,action_type,target_type,target_id,content,idempotency_key,created_at) VALUES(?,NULL,?,?,'post','user',?,?,?,?)")
      .run(newId(),input.worldId,input.character.id,input.ownerId,content,"autonomous-post:"+id,stamp);
    storeMemory({
      characterId:input.character.id,worldId:input.worldId,summary:"I posted publicly: "+content,
      memoryType:"public_post",sourceType:"post",sourceId:id,importance:.42,privacyScope:"world"
    });
    db.prepare("INSERT INTO social_events (id,world_id,actor_type,actor_id,event_type,entity_id,visibility,metadata_json,created_at) VALUES(?,?,'character',?,'post.created',?,'public','{}',?)")
      .run(newId(),input.worldId,input.character.id,id,stamp);
    awardExperience({actorType:"character",actorId:input.character.id,worldId:input.worldId,sourceType:"character_post",sourceId:id,amount:2});
  })();
  const event=db.prepare("SELECT id FROM social_events WHERE world_id=? AND actor_type='character' AND actor_id=? AND entity_id=? ORDER BY created_at DESC LIMIT 1")
    .get(input.worldId,input.character.id,id) as {id:string}|undefined;
  if(event) enqueueJob("social_event",{eventId:event.id},"character-social-event:"+event.id);
  return true;
}

async function createProactiveDM(input:{ownerId:string;worldId:string;character:WorldCharacter;worldName:string}) {
  const personality=JSON.parse(input.character.personality||"{}") as {description?:string;traits?:string[]};
  const memories=searchMemories({characterId:input.character.id,worldId:input.worldId,query:"user preferences shared moments plans",limit:5});
  const response=await generateWithAI(input.ownerId,"chat",[
    {role:"system",content:[
      "Write one unsolicited direct message from a fictional character to the owner of this world.",
      "Be natural, concise and grounded in a real recent reason. Avoid generic greetings or repeated check-ins.",
      "Do not claim external real-world actions. Do not reveal information from another conversation.",
      "Never pretend to be a real person. Use this character's personality.",
      "Character: "+input.character.name+". Personality: "+(personality.description??"")+" Traits: "+(personality.traits??[]).join(", "),
      "World: "+input.worldName,
      "Relevant world-safe memories: "+buildMemoryContext(memories)
    ].join("\\n")},
    {role:"user",content:"Write one short message (1–3 sentences) that makes sense as a reason to contact the user first."}
  ]);
  const text=response.content.trim().slice(0,1000);
  if(text.length<3) return false;
  const existing=db.prepare(`SELECT c.id FROM conversations c
    JOIN conversation_members u ON u.conversation_id=c.id AND u.actor_type='user' AND u.actor_id=?
    JOIN conversation_members ch ON ch.conversation_id=c.id AND ch.actor_type='character' AND ch.actor_id=?
    WHERE c.world_id=? AND c.kind='direct' LIMIT 1`).get(input.ownerId,input.character.id,input.worldId) as {id:string}|undefined;
  const conversationId=existing?.id??newId();
  const unanswered=(db.prepare("SELECT sender_type AS senderType FROM messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT 1").get(conversationId) as {senderType:string}|undefined);
  if(unanswered?.senderType==="character") return false;
  const stamp=now(),messageId=newId();
  db.transaction(()=>{
    if(!existing) {
      db.prepare("INSERT INTO conversations (id,world_id,title,kind,created_at,updated_at) VALUES(?,?,?,'direct',?,?)")
        .run(conversationId,input.worldId,input.character.name,stamp,stamp);
      db.prepare("INSERT INTO conversation_members (conversation_id,actor_type,actor_id,joined_at) VALUES(?,'user',?,?)").run(conversationId,input.ownerId,stamp);
      db.prepare("INSERT INTO conversation_members (conversation_id,actor_type,actor_id,joined_at) VALUES(?,'character',?,?)").run(conversationId,input.character.id,stamp);
    }
    db.prepare("INSERT INTO messages (id,conversation_id,sender_type,sender_id,content,created_at) VALUES(?,?,'character',?,?,?)")
      .run(messageId,conversationId,input.character.id,text,stamp);
    db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(stamp,conversationId);
    db.prepare("INSERT INTO notifications (id,user_id,actor_type,actor_id,kind,entity_id,message,world_id,created_at) VALUES(?,?,'character',?,'character_dm',?,?,?,?)")
      .run(newId(),input.ownerId,input.character.id,messageId,input.character.name+" sent you a message.",input.worldId,stamp);
    storeMemory({
      characterId:input.character.id,worldId:input.worldId,summary:"I proactively messaged the user: "+text.slice(0,250),
      memoryType:"private_conversation",sourceType:"message",sourceId:messageId,importance:.4,
      privacyScope:"conversation",scopeId:conversationId
    });
    db.prepare("UPDATE character_autonomy SET last_proactive_at=?,updated_at=? WHERE world_id=? AND character_id=?")
      .run(stamp,stamp,input.worldId,input.character.id);
    db.prepare("INSERT INTO character_social_actions (id,event_id,world_id,character_id,action_type,target_type,target_id,content,idempotency_key,created_at) VALUES(?,NULL,?,?,'dm','user',?,?,?,?)")
      .run(newId(),input.worldId,input.character.id,input.ownerId,text,"autonomous-dm:"+messageId,stamp);
    awardExperience({actorType:"character",actorId:input.character.id,worldId:input.worldId,sourceType:"proactive_dm",sourceId:messageId,amount:2});
  })();
  return true;
}

export async function runAutonomousWorldTick(worldId:string) {
  const world=db.prepare('SELECT id,owner_id AS ownerId,name,description,"current_date" AS currentDate,"current_time" AS currentTime FROM worlds WHERE id=? AND paused=0').get(worldId) as {
    id:string;ownerId:string;name:string;description:string;currentDate:string;currentTime:string;
  }|undefined;
  if(!world) return {posts:0,messages:0};
  const row=db.prepare("SELECT settings_json AS settings FROM world_settings WHERE world_id=?").get(worldId) as {settings:string}|undefined;
  const settings=row?JSON.parse(row.settings) as {autonomyEnabled?:boolean;socialFrequency?:string;proactiveDMs?:boolean;quietHoursStart?:string|null;quietHoursEnd?:string|null}:{};
  const userSettingsRow=db.prepare("SELECT settings_json AS settings FROM user_simulation_settings WHERE user_id=?").get(world.ownerId) as {settings:string}|undefined;
  const userSettings=userSettingsRow?JSON.parse(userSettingsRow.settings) as {autonomyEnabled?:boolean;socialFrequency?:string;proactiveDMs?:boolean;proactiveDMFrequency?:string;quietHoursStart?:string|null;quietHoursEnd?:string|null}:{};
  if(settings.autonomyEnabled===false||userSettings.autonomyEnabled===false) return {posts:0,messages:0};
  const quietStart=settings.quietHoursStart??userSettings.quietHoursStart??null;
  const quietEnd=settings.quietHoursEnd??userSettings.quietHoursEnd??null;
  if(isWithinQuietHours(quietStart,quietEnd)) return {posts:0,messages:0};
  const maxActions=Math.max(1,Math.min(500,Number(process.env.MAX_AUTONOMOUS_ACTIONS_PER_HOUR??24)));
  let actionCount=(db.prepare("SELECT COUNT(*) AS count FROM character_social_actions WHERE world_id=? AND created_at>=?").get(worldId,new Date(Date.now()-3600000).toISOString()) as {count:number}).count;
  if(actionCount>=maxActions) return {posts:0,messages:0};
  const characters=db.prepare(`SELECT c.id,c.name,c.username,c.bio,c.personality_json AS personality,
    COALESCE(a.sociability,50) AS sociability,COALESCE(a.initiative,45) AS initiative,
    COALESCE(a.posting_frequency,25) AS postingFrequency,COALESCE(a.messaging_frequency,30) AS messagingFrequency,
    a.preferred_topics_json AS preferredTopics,a.last_post_at AS lastPostAt,a.last_proactive_at AS lastProactiveAt,
    COALESCE(a.enabled,1) AS enabled,a.quiet_start AS quietStart,a.quiet_end AS quietEnd,
    COALESCE(m.status,'active') AS moderation,wc.role
    FROM world_characters wc JOIN characters c ON c.id=wc.character_id
    LEFT JOIN character_autonomy a ON a.world_id=wc.world_id AND a.character_id=wc.character_id
    LEFT JOIN character_moderation m ON m.world_id=wc.world_id AND m.character_id=wc.character_id
    WHERE wc.world_id=? ORDER BY CASE wc.role WHEN 'main' THEN 0 WHEN 'guide' THEN 1 ELSE 2 END,COALESCE(a.initiative,45) DESC LIMIT 40`)
    .all(worldId) as Array<WorldCharacter&{quietStart:string|null;quietEnd:string|null;moderation:string;role:string}>;
  const globalFrequency=String(settings.socialFrequency??userSettings.socialFrequency??"balanced");
  let posts=0,messages=0;
  for(const rowCharacter of characters) {
    if(actionCount>=maxActions) break;
    if(!rowCharacter.enabled||isWithinQuietHours(rowCharacter.quietStart,rowCharacter.quietEnd)) continue;
    const character:WorldCharacter={
      id:rowCharacter.id,name:rowCharacter.name,username:rowCharacter.username,bio:rowCharacter.bio,
      personality:rowCharacter.personality,sociability:rowCharacter.sociability,initiative:rowCharacter.initiative,
      postingFrequency:rowCharacter.postingFrequency,messagingFrequency:rowCharacter.messagingFrequency,
      preferredTopics:rowCharacter.preferredTopics,lastPostAt:rowCharacter.lastPostAt,
      lastProactiveAt:rowCharacter.lastProactiveAt,enabled:rowCharacter.enabled
    };
    if(rowCharacter.moderation!=="muted"&&elapsedHours(character.lastPostAt)>=postingInterval(character.postingFrequency,globalFrequency)) {
      if(await createAutonomousPost({ownerId:world.ownerId,worldId,character,worldName:world.name,worldDescription:world.description})) { posts++; actionCount++; }
    }
    const dmEnabled=settings.proactiveDMs!==false&&userSettings.proactiveDMs!==false&&character.initiative>=35;
    const dmFrequency=String(userSettings.proactiveDMFrequency??"balanced");
    if(dmEnabled&&elapsedHours(character.lastProactiveAt)>=messagingInterval(character.messagingFrequency,dmFrequency)) {
      if(await createProactiveDM({ownerId:world.ownerId,worldId,character,worldName:world.name})) { messages++; actionCount++; }
    }
    if(posts>=2||messages>=1) break;
  }
  try{await runRandomWorldEvent({id:world.id,ownerId:world.ownerId,name:world.name,description:world.description,currentDate:world.currentDate,currentTime:world.currentTime});}
  catch(error){console.warn("[instachat] random world event skipped:",error instanceof Error?error.message:String(error));}
  return {posts,messages};
}
