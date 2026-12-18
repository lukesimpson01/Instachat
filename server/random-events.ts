import { db,newId,now } from "./db.js";
import { generateWithAI } from "./ai.js";
import { enqueueJob } from "./queue.js";
import { storeMemory } from "./memory.js";
import { ensureCharacterSoul,promoteCharacter } from "./souls.js";

type WorldEventContext={id:string;ownerId:string;name:string;description:string;currentDate:string;currentTime:string};
type CastRow={id:string;name:string;username:string;bio:string;personality:string;avatarUrl:string|null;role:string};

function nextEventTime(currentDate:string,currentTime:string){
  const next=new Date(currentDate+"T"+currentTime+":00.000Z");
  next.setUTCHours(next.getUTCHours()+8+Math.floor(Math.random()*17));
  return next.toISOString().slice(0,16);
}
function parseGenerated(raw:string):Record<string,unknown>{
  const text=raw.trim().replace(/^[\x60]{3}(?:json)?\s*/i,"").replace(/\s*[\x60]{3}$/,"");
  const start=text.indexOf("{"),end=text.lastIndexOf("}");
  if(start<0||end<=start)throw new Error("Random event generation returned invalid JSON.");
  return JSON.parse(text.slice(start,end+1)) as Record<string,unknown>;
}

export async function runRandomWorldEvent(world:WorldEventContext){
  const current=new Date(world.currentDate+"T"+world.currentTime+":00.000Z").toISOString().slice(0,16);
  const state=db.prepare("SELECT next_event_at AS nextEventAt,enabled FROM world_event_state WHERE world_id=?")
    .get(world.id) as {nextEventAt:string;enabled:number}|undefined;
  if(!state){
    db.prepare("INSERT INTO world_event_state (world_id,next_event_at,enabled,updated_at) VALUES(?,?,1,?)")
      .run(world.id,nextEventTime(world.currentDate,world.currentTime),now());
    return false;
  }
  if(!state.enabled||current<state.nextEventAt)return false;

  const cast=db.prepare("SELECT c.id,c.name,c.username,c.bio,c.personality_json AS personality,c.avatar_url AS avatarUrl,wc.role FROM world_characters wc JOIN characters c ON c.id=wc.character_id WHERE wc.world_id=? AND lower(c.username)<>'godfather' AND NOT EXISTS(SELECT 1 FROM character_moderation m WHERE m.world_id=wc.world_id AND m.character_id=c.id AND m.status='muted') ORDER BY CASE wc.role WHEN 'main' THEN 0 WHEN 'guide' THEN 1 ELSE 2 END,c.name LIMIT 28")
    .all(world.id) as CastRow[];
  const recentPosts=db.prepare("SELECT p.content,c.username FROM posts p LEFT JOIN characters c ON c.id=p.actor_id AND p.actor_type='character' WHERE p.world_id=? ORDER BY p.created_at DESC LIMIT 18")
    .all(world.id);
  const recentEvents=db.prepare("SELECT event_type AS type,title,summary FROM world_random_events WHERE world_id=? ORDER BY created_at DESC LIMIT 15")
    .all(world.id);
  const result=await generateWithAI(world.ownerId,"world_generation",[
    {role:"system",content:[
      "You are the generative event director of a persistent fictional social-media world.",
      "Create one surprising but coherent event based on cast personalities, relationships and recent events. Avoid repeating recent events.",
      "Choose: viral_post, argument, new_stranger, public_profile, profile_visit, or world_news.",
      "Return JSON only with type,title,summary and relevant fields: authorUsername,secondUsername,postText,replyText,targetUsername,visitorUsernames,headline,body,newCharacter.",
      "newCharacter must include name,username,bio,personality,traits. Use real-looking but fictional names and usernames.",
      "For argument choose two existing fictional characters and write a starter post plus a natural reply comment.",
      "For viral_post create a strong discussion hook and give it viral metadata.",
      "For public_profile bring an existing stranger or a newly generated person into the recurring cast.",
      "For profile_visit, choose 1–3 existing stranger characters or introduce a new visitor; these fictional characters discover the user's profile and become eligible to react to later public posts. For world_news create a fictional headline and body that characters may discuss.",
      "Never use real private data, never imply actions on real social accounts, and never report fictional rumours as verified real-world facts.",
      "Keep the event compact, natural and consistent with the world."
    ].join("\n")},
    {role:"user",content:JSON.stringify({world:{name:world.name,description:world.description},cast:cast.map(item=>({name:item.name,username:item.username,bio:item.bio,role:item.role})),recentPosts,recentEvents})}
  ],true);
  const event=parseGenerated(result.content);
  const type=String(event.type??"world_news");
  const title=String(event.title??"Something new is happening");
  const summary=String(event.summary??"The social world has a new story to discuss.");
  const stamp=now(),randomEventId=newId();
  const castByUsername=(username:string)=>cast.find(item=>item.username.toLowerCase()===username.replace(/^@/,"").toLowerCase());
  function publish(character:CastRow,content:string,viral:boolean){
    const postId=newId(),socialEventId=newId();
    db.prepare("INSERT INTO posts (id,owner_id,world_id,content,visibility,created_at,updated_at,actor_type,actor_id) VALUES(?,?,?,?,'public',?,?,'character',?)")
      .run(postId,world.ownerId,world.id,content.slice(0,400),stamp,stamp,character.id);
    db.prepare("INSERT INTO social_events (id,world_id,actor_type,actor_id,event_type,entity_id,visibility,metadata_json,created_at) VALUES(?,?,'character',?,'post.created',?,'public',?,?)")
      .run(socialEventId,world.id,character.id,postId,JSON.stringify({viral,randomEventId}),stamp);
    enqueueJob("social_event",{eventId:socialEventId},"random-world-post:"+socialEventId);
    storeMemory({characterId:character.id,worldId:world.id,summary:"I posted publicly during '"+title+"': "+content.slice(0,220),memoryType:"public_post",sourceType:"post",sourceId:postId,importance:viral ? 0.82 : 0.55,privacyScope:"world"});
    return postId;
  }
  function createStranger():CastRow{
    const data=event.newCharacter&&typeof event.newCharacter==="object"?event.newCharacter as Record<string,unknown>:{};
    const name=String(data.name??"A New Face").trim().slice(0,80);
    let username=String(data.username??("guest_"+newId().slice(0,7))).toLowerCase().replace(/[^a-z0-9_.]/g,"").slice(0,30);
    if(username.length<3)username="guest_"+newId().slice(0,7);
    if(db.prepare("SELECT 1 FROM characters WHERE owner_id=? AND lower(username)=lower(?)").get(world.ownerId,username))username=(username.slice(0,23)+"_"+newId().slice(0,5)).slice(0,30);
    const bio=String(data.bio??"A new face in the community.").slice(0,280);
    const personality=JSON.stringify({description:String(data.personality??"Socially curious with a distinct point of view."),traits:Array.isArray(data.traits)?data.traits.map(String).slice(0,12):[],role:"stranger"});
    const id=newId();
    db.prepare("INSERT INTO characters (id,owner_id,name,username,bio,kind,personality_json,created_at,updated_at) VALUES(?,?,?,?,?,'original',?,?,?)")
      .run(id,world.ownerId,name,username,bio,personality,stamp,stamp);
    db.prepare("INSERT INTO world_characters (world_id,character_id,role,local_context_json,joined_at) VALUES(?,?,'stranger',?,?)")
      .run(world.id,id,JSON.stringify({entryReason:title}),stamp);
    db.prepare("INSERT INTO character_autonomy (world_id,character_id,sociability,initiative,posting_frequency,comment_frequency,messaging_frequency,group_participation,preferred_topics_json,enabled,updated_at) VALUES(?,?,68,72,52,65,48,62,'[]',1,?)")
      .run(world.id,id,stamp);
    ensureCharacterSoul(world.id,id,world.ownerId);
    return {id,name,username,bio,personality,avatarUrl:null,role:"stranger"};
  }

  let entityId:string|null=null;
  if(type==="new_stranger"){
    const stranger=createStranger();
    entityId=publish(stranger,String(event.postText??("Hey everyone, I'm "+stranger.name+". "+summary)),true);
  }else if(type==="argument"){
    const first=castByUsername(String(event.authorUsername??""));
    const second=castByUsername(String(event.secondUsername??""));
    if(first&&second&&first.id!==second.id){
      promoteCharacter(world.id,first.id,world.ownerId,"was drawn into a public disagreement");
      promoteCharacter(world.id,second.id,world.ownerId,"was drawn into a public disagreement");
      const postId=publish(first,String(event.postText??summary),false);
      const commentId=newId(),socialEventId=newId();
      const reply=String(event.replyText??"I don't see it that way.").slice(0,1000);
      db.prepare("INSERT INTO comments (id,post_id,owner_id,parent_id,content,created_at,actor_type,actor_id) VALUES(?,?,?,NULL,?,?,'character',?)")
        .run(commentId,postId,world.ownerId,reply,stamp,second.id);
      db.prepare("INSERT INTO social_events (id,world_id,actor_type,actor_id,event_type,entity_id,visibility,metadata_json,created_at) VALUES(?,?,'character',?,'comment.created',?,'public',?,?)")
        .run(socialEventId,world.id,second.id,commentId,JSON.stringify({randomEventId}),stamp);
      enqueueJob("social_event",{eventId:socialEventId},"random-world-argument:"+socialEventId);
      entityId=postId;
    }
  }else if(type==="public_profile"){
    const target=castByUsername(String(event.targetUsername??""))??createStranger();
    promoteCharacter(world.id,target.id,world.ownerId,"their profile gained sudden attention after '"+title+"'");
    entityId=publish(target,String(event.postText??summary),true);
  }else if(type==="profile_visit"){
    const requested=Array.isArray(event.visitorUsernames)?event.visitorUsernames.map(String):[];
    const visitors:CastRow[]=[];
    for(const username of requested.slice(0,3)){
      const match=castByUsername(username);
      if(match)visitors.push(match);
    }
    if(!visitors.length)visitors.push(createStranger());
    for(const visitor of visitors){
      const existing=db.prepare("SELECT 1 FROM profile_views WHERE target_user_id=? AND world_id=? AND viewer_type='character' AND viewer_id=?")
        .get(world.ownerId,world.id,visitor.id);
      if(existing)continue;
      db.prepare("INSERT INTO profile_views (target_user_id,world_id,viewer_type,viewer_id,first_viewed_at,last_viewed_at) VALUES(?,?,'character',?,?,?)")
        .run(world.ownerId,world.id,visitor.id,stamp,stamp);
      storeMemory({characterId:visitor.id,worldId:world.id,summary:"I discovered the owner's profile and started paying attention to their public posts.",memoryType:"profile_visit",sourceType:"world_event",sourceId:randomEventId,importance:.5,privacyScope:"world"});
    }
  }else{
    const author=castByUsername(String(event.authorUsername??""))??cast.find(item=>item.role==="main")??cast[0];
    if(author)entityId=publish(author,String(event.body??event.postText??(String(event.headline??title)+": "+summary)),type==="viral_post");
  }
  db.prepare("INSERT INTO world_random_events (id,world_id,event_type,title,summary,entity_id,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(randomEventId,world.id,type,title,summary,entityId,JSON.stringify(event),stamp);
  db.prepare("INSERT INTO world_event_state (world_id,next_event_at,enabled,last_event_id,updated_at) VALUES(?,?,1,?,?) ON CONFLICT(world_id) DO UPDATE SET next_event_at=excluded.next_event_at,last_event_id=excluded.last_event_id,updated_at=excluded.updated_at")
    .run(world.id,nextEventTime(world.currentDate,world.currentTime),randomEventId,stamp);
  return true;
}
