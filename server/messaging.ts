import { db, newId, now } from "./db.js";
import { generateWithAI } from "./ai.js";
import { adjustRelationship } from "./relationships.js";
import { storeMemory } from "./memory.js";
import { canReadPost } from "./permissions.js";
import { enqueueJob } from "./queue.js";
import { isGodfatherCharacter,runGodfatherReply } from "./godfather.js";
import { readCharacterSoul } from "./souls.js";
import { researchText,knowledgeContext } from "./knowledge.js";

const activeReplies = new Set<string>();

type SharedMessage = {
  id:string;senderType:string;senderId:string;content:string;createdAt:string;
  sharedType:string|null;sharedId:string|null;
};
type PostRow = {
  id:string;ownerId:string;worldId:string|null;visibility:string;content:string;
  username:string;displayName:string;createdAt:string;likeCount:number;
  commentCount:number;avatarUrl:string|null;
};
type SearchIntent = { query:string; posts:boolean; accounts:boolean };

export function enqueueCharacterReply(conversationId: string, ownerId: string) {
  if (activeReplies.has(conversationId)) return;
  activeReplies.add(conversationId);
  setImmediate(() => {
    void generateCharacterReply(conversationId, ownerId).finally(() => activeReplies.delete(conversationId));
  });
}

function loadReadablePost(postId:string,userId:string):PostRow|null {
  const item=db.prepare(`
    SELECT p.id,p.owner_id AS ownerId,p.world_id AS worldId,p.visibility,p.content,p.created_at AS createdAt,
      CASE WHEN p.actor_type='character' THEN ch.username ELSE u.username END AS username,
      CASE WHEN p.actor_type='character' THEN ch.name ELSE u.display_name END AS displayName,
      CASE WHEN p.actor_type='character' THEN ch.avatar_url ELSE u.avatar_url END AS avatarUrl,
      (SELECT COUNT(*) FROM post_likes l WHERE l.post_id=p.id)+(SELECT COUNT(*) FROM character_likes cl WHERE cl.post_id=p.id) AS likeCount,
      (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id) AS commentCount
    FROM posts p JOIN users u ON u.id=p.owner_id
    LEFT JOIN characters ch ON p.actor_type='character' AND ch.id=p.actor_id
    WHERE p.id=?
  `).get(postId) as PostRow|undefined;
  return item&&canReadPost(userId,item)?item:null;
}

function formatPostContext(post:PostRow) {
  const comments=db.prepare(`
    SELECT c.content,
      CASE WHEN c.actor_type='character' THEN ch.name ELSE u.display_name END AS author
    FROM comments c
    LEFT JOIN users u ON c.actor_type='user' AND u.id=c.owner_id
    LEFT JOIN characters ch ON c.actor_type='character' AND ch.id=c.actor_id
    WHERE c.post_id=? ORDER BY c.created_at DESC LIMIT 16
  `).all(post.id) as Array<{content:string;author:string|null}>;
  const thread=comments.reverse().map(comment=>"@"+(comment.author||"someone")+": "+comment.content.slice(0,220));
  return [
    "Post ID: "+post.id,
    "Author: @"+post.username+" ("+post.displayName+")",
    "Published: "+post.createdAt,
    "Caption: "+post.content.slice(0,1000),
    "Engagement: "+post.likeCount+" likes, "+post.commentCount+" comments.",
    "Recent discussion (oldest to newest):",
    thread.length?thread.join("\n"):"No comments yet."
  ].join("\n");
}

function buildSharedContext(userId:string,recent:SharedMessage[]) {
  const blocks:string[]=[];
  for(const message of recent.filter(item=>item.sharedType&&item.sharedId).slice(0,6)){
    if(message.sharedType==="post"){
      const post=loadReadablePost(message.sharedId!,userId);
      if(post) blocks.push("A post shared in this conversation:\n"+formatPostContext(post));
    } else if(message.sharedType==="profile"){
      const profile=db.prepare("SELECT username,display_name AS displayName,bio FROM users WHERE id=?").get(message.sharedId!) as {username:string;displayName:string;bio:string}|undefined;
      if(profile) blocks.push("A profile shared in this conversation: @"+profile.username+" ("+profile.displayName+"). Bio: "+profile.bio.slice(0,400)+".");
    } else if(message.sharedType==="character"){
      const character=db.prepare(`SELECT c.name,c.username,c.bio FROM characters c WHERE c.id=? AND (c.owner_id=? OR EXISTS(
        SELECT 1 FROM world_characters wc JOIN world_members wm ON wm.world_id=wc.world_id
        WHERE wc.character_id=c.id AND wm.user_id=? AND wm.status='active'))`).get(message.sharedId!,userId,userId) as {name:string;username:string;bio:string}|undefined;
      if(character) blocks.push("A character profile shared in this conversation: "+character.name+" (@"+character.username+"). Bio: "+character.bio.slice(0,400)+".");
    } else if(message.sharedType==="story"){
      const story=db.prepare("SELECT content,expires_at AS expiresAt FROM stories WHERE id=?").get(message.sharedId!) as {content:string;expiresAt:string}|undefined;
      if(story&&story.expiresAt>now()) blocks.push("A story shared in this conversation: "+story.content.slice(0,500));
    } else if(message.sharedType==="world"){
      const world=db.prepare("SELECT name,description FROM worlds WHERE id=? AND (owner_id=? OR EXISTS(SELECT 1 FROM world_members WHERE world_id=worlds.id AND user_id=? AND status='active'))").get(message.sharedId!,userId,userId) as {name:string;description:string}|undefined;
      if(world) blocks.push("A world shared in this conversation: "+world.name+". "+world.description.slice(0,400));
    }
  }
  return blocks.join("\n\n");
}

const SEARCH_STOP_WORDS=new Set(["find","search","look","lookup","up","show","me","pull","please","can","you","could","would","the","a","an","some","any","for","of","to","with","about","that","where","who","which","is","are","has","have","on","from","by","post","posts","account","accounts","profile","profiles","user","users","person","people","creator","creators","character","characters","named","picture","pictures","photo","photos","reel","reels"]);
function getSearchIntent(message:string):SearchIntent|null {
  if(!/\b(find|search|look\s*up|show\s+me|pull\s+up|discover)\b/i.test(message)) return null;
  const posts=/\b(posts?|pictures?|photos?|reels?)\b/i.test(message);
  const accounts=/\b(accounts?|profiles?|users?|people|person|creators?|characters?)\b/i.test(message)||/@[a-z0-9_.]+/i.test(message);
  if(!posts&&!accounts) return null;
  const tokens=(message.match(/@[a-z0-9_.]+|[a-z0-9_.'-]{2,}/gi)??[])
    .filter(token=>!SEARCH_STOP_WORDS.has(token.toLowerCase().replace(/^@/,"")));
  const query=tokens.slice(-7).join(" ").trim()||message.trim().slice(0,80);
  return {query,posts,accounts};
}

function findSocialContent(userId:string,intent:SearchIntent) {
  const raw=intent.query.replace(/^@/,"").trim();
  const terms=(raw.match(/@[a-z0-9_.]+|[a-z0-9_.'-]{2,}/gi)??[raw]).map(term=>term.replace(/^@/,"")).filter(Boolean).slice(0,7);
  const needles=terms.map(term=>"%"+term.replace(/[%_]/g,"")+"%");
  const foundPosts:PostRow[]=[];
  const foundAccounts:Array<{id:string;username:string;displayName:string;bio:string}>=[];
  const foundCharacters:Array<{id:string;name:string;username:string;bio:string}>=[];
  if(intent.posts){
    const matchSql=needles.map(()=>"(p.content LIKE ? OR u.username LIKE ? OR u.display_name LIKE ? OR ch.username LIKE ? OR ch.name LIKE ?)").join(" OR ")||"(p.content LIKE ?)";
    const matchParams=needles.length?needles.flatMap(needle=>[needle,needle,needle,needle,needle]):["%"+raw+"%"];
    const rows=db.prepare(`
      SELECT p.id,p.owner_id AS ownerId,p.world_id AS worldId,p.visibility,p.content,p.created_at AS createdAt,
        CASE WHEN p.actor_type='character' THEN ch.username ELSE u.username END AS username,
        CASE WHEN p.actor_type='character' THEN ch.name ELSE u.display_name END AS displayName,
        CASE WHEN p.actor_type='character' THEN ch.avatar_url ELSE u.avatar_url END AS avatarUrl,
        (SELECT COUNT(*) FROM post_likes l WHERE l.post_id=p.id)+(SELECT COUNT(*) FROM character_likes cl WHERE cl.post_id=p.id) AS likeCount,
        (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id) AS commentCount
      FROM posts p JOIN users u ON u.id=p.owner_id
      LEFT JOIN characters ch ON p.actor_type='character' AND ch.id=p.actor_id
      WHERE (p.visibility='public' OR p.owner_id=? OR (p.visibility='followers' AND EXISTS(SELECT 1 FROM follows f WHERE f.follower_id=? AND f.following_id=p.owner_id)))
        AND (${matchSql})
      ORDER BY p.created_at DESC LIMIT 30
    `).all(userId,userId,...matchParams) as PostRow[];
    for(const row of rows){if(canReadPost(userId,row)){foundPosts.push(row);if(foundPosts.length>=4)break;}}
  }
  if(intent.accounts){
    const matchSql=needles.map(()=>"(username LIKE ? OR display_name LIKE ? OR bio LIKE ?)").join(" OR ")||"(username LIKE ?)";
    const matchParams=needles.length?needles.flatMap(needle=>[needle,needle,needle]):["%"+raw+"%"];
    const accounts=db.prepare("SELECT id,username,display_name AS displayName,bio FROM users WHERE id<>? AND ("+matchSql+") ORDER BY username LIMIT 5")
      .all(userId,...matchParams) as Array<{id:string;username:string;displayName:string;bio:string}>;
    foundAccounts.push(...accounts);
    const characterNeedles=needles.length?needles.slice(0,2):["%"+raw+"%"];
    const characterSql=characterNeedles.map(() => "(username LIKE ? OR name LIKE ? OR bio LIKE ?)").join(" OR ");
    const characters=db.prepare("SELECT id,name,username,bio FROM characters WHERE owner_id=? AND ("+characterSql+") ORDER BY name LIMIT 5")
      .all(userId,...characterNeedles.flatMap(needle=>[needle,needle,needle])) as Array<{id:string;name:string;username:string;bio:string}>;
    foundCharacters.push(...characters);
  }
  return {posts:foundPosts,accounts:foundAccounts,characters:foundCharacters};
}

function performRequestedPostAction(conversationId:string,ownerId:string,characterId:string,text:string) {
  const latestPost=db.prepare("SELECT shared_id AS postId FROM messages WHERE conversation_id=? AND shared_type='post' ORDER BY created_at DESC LIMIT 1")
    .get(conversationId) as {postId:string}|undefined;
  if(!latestPost) return "";
  const post=loadReadablePost(latestPost.postId,ownerId);
  if(!post) return "";
  if(/\b(like|heart)\b.*\b(this|that|it|post)\b|\b(this|that|it)\s+post\s+deserves?\s+a\s+like\b/i.test(text)){
    db.prepare("INSERT OR IGNORE INTO character_likes (post_id,character_id,created_at) VALUES(?,?,?)").run(post.id,characterId,now());
    if(post.ownerId!==ownerId){
      db.prepare("INSERT INTO notifications (id,user_id,actor_type,actor_id,kind,entity_id,message,world_id,created_at) VALUES(?,?,'character',?,'post_like',?,?,?,?)")
        .run(newId(),post.ownerId,characterId,post.id,"A character liked your post.",post.worldId,now());
    }
    return "The character liked the shared post: @"+post.username+" — "+post.content.slice(0,180);
  }
  const commentIntent=/\b(comment|reply)\b.*\b(this|that|it|post)\b/i.test(text);
  if(commentIntent){
    const said=text.match(/\b(?:saying|with the text|comment:?)\s+["“']?(.+?)["”']?\s*$/i);
    if(!said?.[1]) return "The user asked for a comment but did not specify what to say. Ask what they would like the character to write; do not publish a comment yet.";
    const comment=said[1].trim().slice(0,1000);
    const stamp=now(),commentId=newId();
    db.transaction(()=>{
      db.prepare("INSERT INTO comments (id,post_id,owner_id,parent_id,content,created_at,actor_type,actor_id) VALUES(?,?,?,NULL,?,?,'character',?)")
        .run(commentId,post.id,ownerId,comment,stamp,characterId);
      if(post.ownerId!==ownerId){
        db.prepare("INSERT INTO notifications (id,user_id,actor_type,actor_id,kind,entity_id,message,world_id,created_at) VALUES(?,?,'character',?,'post_comment',?,?,?,?)")
          .run(newId(),post.ownerId,characterId,commentId,"A character commented on your post.",post.worldId,stamp);
      }
      if(post.worldId){
        const eventId=newId();
        db.prepare("INSERT INTO social_events (id,world_id,actor_type,actor_id,event_type,entity_id,visibility,metadata_json,created_at) VALUES(?,?,'character',?,'comment.created',?,'public','{}',?)")
          .run(eventId,post.worldId,characterId,commentId,stamp);
        enqueueJob("social_event",{eventId},"character-comment:"+eventId);
      }
    })();
    return "The character commented on the shared post: "+comment;
  }
  return "";
}

async function generateCharacterReply(conversationId: string, ownerId: string) {
  const participant = db.prepare(
    "SELECT cm.actor_id AS characterId,c.name,c.username,c.bio,c.personality_json AS personality,cv.world_id AS worldId,wc.local_context_json AS localContext FROM conversation_members cm JOIN characters c ON c.id=cm.actor_id JOIN conversations cv ON cv.id=cm.conversation_id LEFT JOIN world_characters wc ON wc.world_id=cv.world_id AND wc.character_id=c.id WHERE cm.conversation_id=? AND cm.actor_type='character' AND ((cv.world_id IS NULL AND c.owner_id=?) OR (cv.world_id IS NOT NULL AND wc.character_id IS NOT NULL)) LIMIT 1"
  ).get(conversationId, ownerId) as {
    characterId: string; name: string; username: string; bio: string; personality: string; worldId: string | null; localContext: string | null;
  } | undefined;
  if (!participant) return;

  const recent = db.prepare(
    "SELECT id,sender_type AS senderType,sender_id AS senderId,content,shared_type AS sharedType,shared_id AS sharedId,created_at AS createdAt FROM messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT 16"
  ).all(conversationId) as SharedMessage[];
  if (!recent.length || recent[0].senderType !== "user") return;

  if(isGodfatherCharacter(participant)){
    try{
      const reply=await runGodfatherReply({
        conversationId,ownerId,characterId:participant.characterId,
        latestUserMessage:recent[0].content,latestMessageId:recent[0].id,latestSharedType:recent[0].sharedType,latestSharedId:recent[0].sharedId,
        history:recent.slice().reverse().map(item=>({senderType:item.senderType,senderId:item.senderId,content:item.content}))
      });
      const content=(reply??"The world is quiet. Tell me what you want to change.").trim().slice(0,1800);
      if(!content)return;
      const latest=db.prepare("SELECT id,sender_type AS senderType FROM messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT 1")
        .get(conversationId) as {id:string;senderType:string}|undefined;
      if(!latest||latest.senderType!=="user"||latest.id!==recent[0].id)return;
      const stamp=now(),messageId=newId();
      db.transaction(()=>{
        db.prepare("INSERT INTO messages (id,conversation_id,sender_type,sender_id,content,created_at) VALUES(?,?,'character',?,?,?)")
          .run(messageId,conversationId,participant.characterId,content,stamp);
        db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(stamp,conversationId);
        db.prepare("INSERT INTO social_events (id,world_id,actor_type,actor_id,event_type,entity_id,visibility,metadata_json,created_at) VALUES(?,?,'character',?,'dm.received',?,'private','{}',?)")
          .run(newId(),participant.worldId,participant.characterId,messageId,stamp);
        if(participant.worldId)storeMemory({
          characterId:participant.characterId,worldId:participant.worldId,
          summary:"I spoke with the owner about the current state of the world: "+recent[0].content.slice(0,180)+" I replied: "+content.slice(0,180),
          memoryType:"godfather_interaction",sourceType:"private_conversation",sourceId:messageId,
          importance:.72,emotionalWeight:.3,privacyScope:"conversation",scopeId:conversationId
        });
      })();
      return;
    }catch(error){
      const reason=error instanceof Error?error.message:"unknown Godfather error";
      console.warn("[instachat] Godfather action failed: "+reason);
      return;
    }
  }

  let worldContext = "";
  let memoryContext = "";
  if (participant.worldId) {
    const world = db.prepare('SELECT name,description,"current_date","current_time",day_number FROM worlds WHERE id=? AND owner_id=?')
      .get(participant.worldId, ownerId) as {
        name: string; description: string; current_date: string; current_time: string; day_number: number;
      } | undefined;
    if (world) {
      const local = participant.localContext ? JSON.parse(participant.localContext) as Record<string, unknown> : {};
      worldContext = [
        "World: " + world.name + ". Setting: " + world.description.slice(0, 700),
        "Simulated time: Day " + world.day_number + ", " + world.current_date + " at " + world.current_time + ".",
        "Character's local world context: " + JSON.stringify(local).slice(0, 1000)
      ].join(" ");
      const memories = db.prepare("SELECT summary FROM character_memories WHERE character_id=? AND world_id=? AND (privacy_scope='world' OR (privacy_scope='conversation' AND scope_id=?)) ORDER BY importance DESC,emotional_weight DESC,created_at DESC LIMIT 8")
        .all(participant.characterId, participant.worldId, conversationId) as Array<{ summary: string }>;
      memoryContext = memories.length
        ? "Relevant memories available to this character in this world or this exact conversation: " + memories.map(memory => "- " + memory.summary).join("\n")
        : "";
    }
  }

  const latestUserMessage = recent[0].content;
  const latestUserMessageId = recent[0].id;
  if(participant.worldId) await researchText(ownerId,latestUserMessage);
  const cachedKnowledge=knowledgeContext(ownerId,latestUserMessage);
  const soulContext=participant.worldId?readCharacterSoul(participant.worldId,participant.characterId):"";
  const sharedContext = buildSharedContext(ownerId,recent);
  const interactionContext = performRequestedPostAction(conversationId,ownerId,participant.characterId,latestUserMessage);
  const searchIntent = getSearchIntent(latestUserMessage);
  const searchResults = searchIntent ? findSocialContent(ownerId,searchIntent) : {posts:[],accounts:[],characters:[]};
  const searchContext = searchIntent ? [
    "The user explicitly asked to find social content on this InstaChat instance.",
    "Search query: "+searchIntent.query,
    "Matching posts: "+(searchResults.posts.length?searchResults.posts.map(item=>"POST "+item.id+" by @"+item.username+": "+item.content.slice(0,240)).join("\n"):"No accessible matching posts."),
    "Matching accounts: "+(searchResults.accounts.length?searchResults.accounts.map(item=>"PROFILE "+item.id+" @"+item.username+" ("+item.displayName+"): "+item.bio.slice(0,140)).join("\n"):"No matching accounts."),
    "Matching characters: "+(searchResults.characters.length?searchResults.characters.map(item=>"CHARACTER "+item.id+" @"+item.username+" ("+item.name+"): "+item.bio.slice(0,140)).join("\n"):"No matching characters.")
  ].join("\n") : "";
  const personality = JSON.parse(participant.personality) as { description?: string; traits?: string[] };
  const system = [
    "You are writing the next in-character direct message for a fictional AI character in InstaChat.",
    "Character: " + participant.name + " (@" + participant.username + ").",
    "Bio: " + participant.bio,
    "Personality: " + (personality.description || "Use the character's established voice and context."),
    "Traits: " + (personality.traits || []).join(", "),
    worldContext,
    memoryContext,
    soulContext ? "Persistent character soul.md:\\n"+soulContext.slice(0,3200) : "",
    cachedKnowledge ? "Cached public background knowledge from the hidden world dictionary:\\n"+cachedKnowledge : "",
    sharedContext ? "SHARED CONTENT CONTEXT — these are actual records available in the conversation. Understand their caption and comments, and discuss the full thread naturally:\n"+sharedContext : "",
    interactionContext ? "POST ACTION RESULT — this action was executed by the application, so describe it honestly:\n"+interactionContext : "",
    searchContext ? "VERIFIED SEARCH RESULTS — use only these real matching records. Never invent an account, post, URL or result. The application will attach clickable result cards after your reply:\n"+searchContext : "",
    "When the user asks about a shared post, answer using its actual caption, author, engagement and comments. You can discuss the tone, compare comments, notice details, explain what people are reacting to, and remember the subject inside this conversation.",
    "When the user asks to find or search for accounts or posts, use the verified search results above. Say clearly when no match was found; do not imply you searched the wider internet.",
    "Write one natural, concise message (usually 1–3 sentences). Stay consistent with the established personality and prior conversation. Do not force every reply to end with a question.",
    "Do not narrate hidden actions or claim you sent messages, posted content, or performed real-world actions unless an application action result above confirms it.",
    "The user understands this is an AI character in a simulated social world. Do not claim to be a real human."
  ].filter(Boolean).join("\n");

  const history = recent.slice().reverse().map(item => ({
    role: item.senderType === "character" ? "assistant" as const : "user" as const,
    content: item.content.slice(0, 2000)+(item.sharedType&&item.sharedId?"\n[Attached "+item.sharedType+" reference: "+item.sharedId+"]":"")
  }));
  try {
    const response = await generateWithAI(ownerId, "chat", [
      { role: "system", content: system },
      ...history
    ]);
    const content = response.content.trim().slice(0, 1600);
    if (!content) return;
    const latest = db.prepare("SELECT id,sender_type AS senderType FROM messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT 1")
      .get(conversationId) as {id:string;senderType:string}|undefined;
    if (!latest || latest.senderType !== "user" || latest.id!==latestUserMessageId) return;

    const stamp = now();
    const messageId = newId();
    const attachments:Array<{type:"post"|"profile"|"character";id:string;worldId:string|null;visibility:string;preview:string}> = [
      ...searchResults.posts.map(item=>({type:"post" as const,id:item.id,worldId:item.worldId,visibility:item.visibility,preview:item.content.slice(0,200)})),
      ...searchResults.accounts.map(item=>({type:"profile" as const,id:item.id,worldId:null,visibility:"public",preview:"@"+item.username+" "+item.displayName})),
      ...searchResults.characters.map(item=>({type:"character" as const,id:item.id,worldId:null,visibility:"public",preview:"@"+item.username+" "+item.name}))
    ];
    db.transaction(() => {
      db.prepare("INSERT INTO messages (id,conversation_id,sender_type,sender_id,content,created_at) VALUES(?,?,'character',?,?,?)")
        .run(messageId, conversationId, participant.characterId, content, stamp);
      db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(stamp, conversationId);
      db.prepare("INSERT INTO social_events (id,world_id,actor_type,actor_id,event_type,entity_id,visibility,metadata_json,created_at) VALUES(?,?,'character',?,'dm.received',?,'private','{}',?)")
        .run(newId(), participant.worldId, participant.characterId, messageId, stamp);
      attachments.forEach((item,index)=>{
        const cardId=newId();
        const cardStamp=new Date(Date.parse(stamp)+index+1).toISOString();
        db.prepare("INSERT INTO messages (id,conversation_id,sender_type,sender_id,content,shared_type,shared_id,created_at) VALUES(?,?,'character',?,?,?,?,?)")
          .run(cardId,conversationId,participant.characterId,"Found "+(item.type==="post"?"a post: ":item.type==="character"?"a character: ":"an account: ")+item.preview,item.type,item.id,cardStamp);
        db.prepare("INSERT INTO shared_content_references (id,conversation_id,message_id,content_type,content_id,world_id,visibility,created_by_type,created_by_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
          .run(newId(),conversationId,cardId,item.type,item.id,item.worldId,item.visibility,"character",participant.characterId,cardStamp);
      });
      if (participant.worldId) {
        adjustRelationship({
          worldId:participant.worldId,characterId:participant.characterId,targetId:"user:"+ownerId,
          friendship:.35,trust:.2,respect:.15
        });
        storeMemory({
          characterId:participant.characterId,worldId:participant.worldId,
          summary:"The user said: "+latestUserMessage.slice(0,180)+" The character replied: "+content.slice(0,180)+(sharedContext?" They discussed shared social content.":""),
          memoryType:"private_conversation",sourceType:"private_conversation",sourceId:messageId,
          importance:.48,emotionalWeight:.2,privacyScope:"conversation",scopeId:conversationId
        });
        if(searchResults.posts.length||searchResults.accounts.length||searchResults.characters.length){
          storeMemory({
            characterId:participant.characterId,worldId:participant.worldId,
            summary:"I searched InstaChat for '"+(searchIntent?.query??"")+"'. Returned "+searchResults.posts.length+" posts, "+searchResults.accounts.length+" accounts and "+searchResults.characters.length+" characters.",
            memoryType:"social_search",sourceType:"private_conversation",sourceId:messageId,
            importance:.35,privacyScope:"conversation",scopeId:conversationId
          });
        }
      }
    })();
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown provider error";
    console.warn("[instachat] Character reply was not generated: " + reason);
  }
}
