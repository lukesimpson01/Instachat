import { db, newId, now } from "./db.js";
import { generateWithAI } from "./ai.js";
import { adjustRelationship } from "./relationships.js";
import { storeMemory } from "./memory.js";

const activeReplies = new Set<string>();

export function enqueueCharacterReply(conversationId: string, ownerId: string) {
  if (activeReplies.has(conversationId)) return;
  activeReplies.add(conversationId);
  setImmediate(() => {
    void generateCharacterReply(conversationId, ownerId).finally(() => activeReplies.delete(conversationId));
  });
}

async function generateCharacterReply(conversationId: string, ownerId: string) {
  const participant = db.prepare(
    "SELECT cm.actor_id AS characterId,c.name,c.username,c.bio,c.personality_json AS personality,cv.world_id AS worldId,wc.local_context_json AS localContext FROM conversation_members cm JOIN characters c ON c.id=cm.actor_id JOIN conversations cv ON cv.id=cm.conversation_id LEFT JOIN world_characters wc ON wc.world_id=cv.world_id AND wc.character_id=c.id WHERE cm.conversation_id=? AND cm.actor_type='character' AND ((cv.world_id IS NULL AND c.owner_id=?) OR (cv.world_id IS NOT NULL AND wc.character_id IS NOT NULL)) LIMIT 1"
  ).get(conversationId, ownerId) as {
    characterId: string; name: string; username: string; bio: string; personality: string; worldId: string | null; localContext: string | null;
  } | undefined;
  if (!participant) return;

  const recent = db.prepare(
    "SELECT id,sender_type AS senderType,content,created_at AS createdAt FROM messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT 16"
  ).all(conversationId) as Array<{ id: string; senderType: string; content: string; createdAt: string }>;
  if (!recent.length || recent[0].senderType !== "user") return;

  let worldContext = "";
  let memoryContext = "";
  if (participant.worldId) {
    const world = db.prepare("SELECT name,description,"current_date","current_time",day_number FROM worlds WHERE id=? AND owner_id=?")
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

  const personality = JSON.parse(participant.personality) as { description?: string; traits?: string[] };
  const system = [
    "You are writing the next in-character direct message for a fictional AI character in InstaChat.",
    "Character: " + participant.name + " (@" + participant.username + ").",
    "Bio: " + participant.bio,
    "Personality: " + (personality.description || "Use the character's established voice and context."),
    "Traits: " + (personality.traits || []).join(", "),
    worldContext,
    memoryContext,
    "Write one natural, concise message (usually 1–3 sentences). Stay consistent with the established personality and prior conversation.",
    "Do not narrate hidden actions or claim you sent messages, posted content, or performed real-world actions. Do not force every reply to end with a question.",
    "The user understands this is an AI character in a simulated social world. Do not claim to be a real human."
  ].filter(Boolean).join("\n");

  const latestUserMessage = recent[0]?.content ?? "";
  const history = recent.reverse().map(item => ({
    role: item.senderType === "character" ? "assistant" as const : "user" as const,
    content: item.content.slice(0, 2000)
  }));
  try {
    const response = await generateWithAI(ownerId, "chat", [
      { role: "system", content: system },
      ...history
    ]);
    const content = response.content.trim().slice(0, 1600);
    if (!content) return;
    const latest = db.prepare("SELECT sender_type AS senderType,created_at AS createdAt FROM messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT 1")
      .get(conversationId) as { senderType: string; createdAt: string } | undefined;
    if (!latest || latest.senderType !== "user") return;

    const stamp = now();
    const messageId = newId();
    db.transaction(() => {
      db.prepare("INSERT INTO messages (id,conversation_id,sender_type,sender_id,content,created_at) VALUES(?,?,'character',?,?,?)")
        .run(messageId, conversationId, participant.characterId, content, stamp);
      db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(stamp, conversationId);
      db.prepare("INSERT INTO social_events (id,world_id,actor_type,actor_id,event_type,entity_id,visibility,metadata_json,created_at) VALUES(?,?,'character',?,'dm.received',?,'private','{}',?)")
        .run(newId(), participant.worldId, participant.characterId, messageId, stamp);
      if (participant.worldId) {
        adjustRelationship({
          worldId:participant.worldId,characterId:participant.characterId,targetId:"user:"+ownerId,
          friendship:.35,trust:.2,respect:.15
        });
        storeMemory({
          characterId:participant.characterId,worldId:participant.worldId,
          summary:"The user said: "+latestUserMessage.slice(0,180)+" The character replied: "+content.slice(0,180),
          memoryType:"private_conversation",sourceType:"private_conversation",sourceId:messageId,
          importance:.45,emotionalWeight:.2,privacyScope:"conversation",scopeId:conversationId
        });
      }
    })();
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown provider error";
    console.warn("[instachat] Character reply was not generated: " + reason);
  }
}
