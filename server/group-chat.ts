import { z } from "zod";
import { db, newId, now } from "./db.js";
import { generateWithAI } from "./ai.js";
import { searchMemories, storeMemory, buildMemoryContext } from "./memory.js";
import { adjustRelationship } from "./relationships.js";
import { awardExperience } from "./progression.js";

const activeGroups=new Set<string>();
const TurnSchema=z.object({
  content:z.string().trim().min(1).max(1200),
  continueConversation:z.boolean().default(true)
});

type GroupCharacter={id:string;ownerId:string;name:string;username:string;bio:string;personality:string;sociability:number;initiative:number;lastSpoke:string|null};

function pickSpeaker(characters:GroupCharacter[],lastMessage:string,lastSpeaker:string|null) {
  const lower=lastMessage.toLowerCase();
  return [...characters].sort((a,b)=>{
    const score=(c:GroupCharacter)=>{
      const mention=lower.includes(c.name.toLowerCase())||lower.includes("@"+c.username.toLowerCase())?50:0;
      const recent=c.id===lastSpeaker?-35:0;
      const initiative=c.initiative*.3;
      const sociability=c.sociability*.1;
      return mention+recent+initiative+sociability;
    };
    return score(b)-score(a);
  })[0];
}

export async function runGroupChatBurst(conversationId:string,force=false) {
  if(activeGroups.has(conversationId)) return;
  activeGroups.add(conversationId);
  try {
    const settings=db.prepare(`SELECT g.owner_id AS ownerId,g.context,g.autonomous,g.pace,g.max_messages_per_burst AS maxMessages,
      g.participation_mode AS participationMode,g.paused,c.world_id AS worldId
      FROM group_chat_settings g JOIN conversations c ON c.id=g.conversation_id WHERE g.conversation_id=?`)
      .get(conversationId) as {
        ownerId:string;context:string;autonomous:number;pace:string;maxMessages:number;
        participationMode:string;paused:number;worldId:string|null;
      }|undefined;
    if(!settings||(!force&&(settings.paused||!settings.autonomous))||!settings.worldId) return;
    const worldIdValue=settings.worldId;
    if(!worldIdValue) return;
    const members=db.prepare(`SELECT c.id,c.owner_id AS ownerId,c.name,c.username,c.bio,c.personality_json AS personality,
      COALESCE(a.sociability,50) AS sociability,COALESCE(a.initiative,45) AS initiative,
      (SELECT MAX(m.created_at) FROM messages m WHERE m.conversation_id=? AND m.sender_type='character' AND m.sender_id=c.id) AS lastSpoke
      FROM conversation_members cm JOIN characters c ON c.id=cm.actor_id
      LEFT JOIN character_autonomy a ON a.world_id=? AND a.character_id=c.id
      WHERE cm.conversation_id=? AND cm.actor_type='character' AND c.owner_id=?`)
      .all(conversationId,worldId,conversationId,settings.ownerId) as GroupCharacter[];
    if(members.length<2) return;
    const runId=newId(),stamp=now();
    db.prepare("INSERT INTO group_chat_runs (id,conversation_id,status,created_at,started_at) VALUES(?,?,'running',?,?)")
      .run(runId,conversationId,stamp,stamp);
    const max=Math.max(4,Math.min(7,settings.maxMessages||5));
    let lastSpeaker:string|null=null;
    let count=0;
    let shouldContinue=true;
    for(let turn=0;turn<max;turn++){
      const history=db.prepare("SELECT sender_type AS senderType,sender_id AS senderId,content FROM messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT 14")
        .all(conversationId) as Array<{senderType:string;senderId:string;content:string}>;
      const lastUser=history.find(message=>message.senderType==="user");
      const latest=history[0];
      const selected=pickSpeaker(members,latest?.content??"",lastSpeaker);
      if(!selected) break;
      const personality=JSON.parse(selected.personality||"{}") as {description?:string;traits?:string[]};
      const relevant=searchMemories({characterId:selected.id,worldId:worldId,conversationId,query:history.slice(0,5).map(v=>v.content).join(" "),limit:5});
      const memoryContext=buildMemoryContext(relevant);
      const prompt=[
        "You are a fictional character in an autonomous private group conversation in InstaChat.",
        "Group context: "+settings.context.slice(0,1200),
        "Your identity: "+selected.name+" (@"+selected.username+"). Bio: "+selected.bio,
        "Personality: "+(personality.description??"")+" Traits: "+(personality.traits??[]).join(", "),
        "Relevant memories available to this character in this conversation: "+(memoryContext||"None."),
        "Current mode: "+settings.participationMode+". Conversation pace: "+settings.pace+".",
        "Write one natural group-chat message. Do not repeat what another member just said. You may joke, disagree, make plans, or stay brief.",
        "Return JSON {content:string,continueConversation:boolean}. Set continueConversation false when the topic has reached a natural pause. Do not ask the user a question every turn.",
        "Do not claim to have performed external actions. Do not pretend to be a real human."
      ].join("\\n");
      const messages=[
        {role:"system" as const,content:prompt},
        ...history.reverse().map(item=>({
          role:item.senderType==="character"?"assistant" as const:"user" as const,
          content:(item.senderType==="character"?(members.find(c=>c.id===item.senderId)?.name??"Character"): "User")+": "+item.content.slice(0,1600)
        }))
      ];
      const result=await generateWithAI(settings.ownerId,"chat",messages,true);
      const raw=result.content.trim().replace(/^[\x60]{3}(?:json)?\\s*/i,"").replace(/\\s*[\x60]{3}$/,"");
      const first=raw.indexOf("{"),last=raw.lastIndexOf("}");
      if(first<0||last<=first) throw new Error("Group chat returned invalid structured output.");
      const turn=TurnSchema.parse(JSON.parse(raw.slice(first,last+1)));
      const created=now(),messageId=newId();
      db.transaction(()=>{
        db.prepare("INSERT INTO messages (id,conversation_id,sender_type,sender_id,content,created_at) VALUES(?,?,'character',?,?,?)")
          .run(messageId,conversationId,selected.id,turn.content,created);
        db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(created,conversationId);
        db.prepare("INSERT INTO social_events (id,world_id,actor_type,actor_id,event_type,entity_id,visibility,metadata_json,created_at) VALUES(?,?,'character',?,'group.message.created',?,'private','{}',?)")
          .run(newId(),worldId,selected.id,messageId,created);
        storeMemory({
          characterId:selected.id,worldId:worldId,summary:"In a group conversation I said: "+turn.content.slice(0,300),
          memoryType:"group_conversation",sourceType:"message",sourceId:messageId,importance:.4,
          privacyScope:"conversation",scopeId:conversationId,peopleInvolved:members.map(m=>m.id)
        });
        if(lastUser) adjustRelationship({worldId:worldId,characterId:selected.id,targetId:"user:"+settings.ownerId,friendship:.15});
        awardExperience({actorType:"character",actorId:selected.id,worldId:worldId,sourceType:"group_chat_turn",sourceId:messageId,amount:1});
      })();
      lastSpeaker=selected.id;
      count++;
      shouldContinue=turn.continueConversation;
      if(!turn.continueConversation) break;
    }
    const nextDelay=settings.pace==="slow"?15*60_000:settings.pace==="active"?2*60_000:5*60_000;
    const nextRunAt=shouldContinue&&count>0&&settings.autonomous&&!settings.paused
      ? new Date(Date.now()+nextDelay).toISOString() : null;
    db.prepare("UPDATE group_chat_settings SET next_run_at=?,updated_at=? WHERE conversation_id=?")
      .run(nextRunAt,now(),conversationId);
    db.prepare("UPDATE group_chat_runs SET status='completed',message_count=?,finished_at=? WHERE id=?")
      .run(count,now(),runId);
  } catch(error) {
    const message=error instanceof Error?error.message:"Group chat worker failed.";
    const running=db.prepare("SELECT id FROM group_chat_runs WHERE conversation_id=? AND status='running' ORDER BY created_at DESC LIMIT 1")
      .get(conversationId) as {id:string}|undefined;
    if(running) db.prepare("UPDATE group_chat_runs SET status='failed',error=?,finished_at=? WHERE id=?").run(message.slice(0,400),now(),running.id);
    throw error;
  } finally {
    activeGroups.delete(conversationId);
  }
}
