import { db, newId, now } from "./db.js";
import { rememberInSoul } from "./souls.js";

type MemoryRow = {
  id:string;summary:string;details:string;memoryType:string;sourceType:string;sourceId:string;
  importance:number;emotionalWeight:number;confidence:number;privacyScope:string;scopeId:string|null;
  createdAt:string;lastReferencedAt:string|null;
};

export type MemoryInput = {
  characterId: string;
  worldId: string;
  summary: string;
  details?: string;
  memoryType?: string;
  sourceType: string;
  sourceId: string;
  importance?: number;
  emotionalWeight?: number;
  confidence?: number;
  privacyScope?: "world" | "conversation" | "private";
  scopeId?: string | null;
  peopleInvolved?: string[];
};

function clamp(value: number, min = 0, max = 1) {
  return Math.min(max,Math.max(min,value));
}

export function storeMemory(input: MemoryInput) {
  const summary = input.summary.trim().slice(0,1000);
  if (!summary) return null;
  const id = newId();
  db.prepare(`INSERT INTO character_memories
    (id,character_id,world_id,summary,source_type,source_id,importance,emotional_weight,created_at,
     memory_type,details,people_json,confidence,privacy_scope,scope_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id,input.characterId,input.worldId,summary,input.sourceType,input.sourceId,
      clamp(input.importance ?? .5),clamp(input.emotionalWeight ?? 0),now(),
      input.memoryType ?? "social_interaction",(input.details ?? "").slice(0,3000),
      JSON.stringify(input.peopleInvolved ?? []),clamp(input.confidence ?? .8),
      input.privacyScope ?? "world",input.scopeId ?? null);
  rememberInSoul({worldId:input.worldId,characterId:input.characterId,summary,ownerId:undefined});
  return id;
}

function tokens(value: string) {
  return [...new Set(value.toLowerCase().match(/[a-z0-9']{3,}/g) ?? [])].slice(0,20);
}

export function searchMemories(input: {
  characterId:string;worldId:string;query:string;conversationId?:string|null;limit?:number;
}) {
  const terms=tokens(input.query);
  const limit=Math.min(20,Math.max(1,input.limit ?? 8));
  const rows=db.prepare(`SELECT id,summary,details,memory_type AS memoryType,source_type AS sourceType,
    source_id AS sourceId,importance,emotional_weight AS emotionalWeight,confidence,
    privacy_scope AS privacyScope,scope_id AS scopeId,created_at AS createdAt,last_referenced_at AS lastReferencedAt
    FROM character_memories WHERE character_id=? AND world_id=?
    AND (privacy_scope='world' OR (privacy_scope='conversation' AND scope_id=?))
    ORDER BY importance DESC,emotional_weight DESC,created_at DESC LIMIT 120`)
    .all(input.characterId,input.worldId,input.conversationId ?? "") as MemoryRow[];
  const nowMs=Date.now();
  const ranked:Array<MemoryRow&{score:number}>=rows.map(row=>{
    const haystack=(row.summary+" "+row.details).toLowerCase();
    const matches=terms.filter(term=>haystack.includes(term)).length;
    const similarity=terms.length ? matches/terms.length : .25;
    const ageDays=Math.max(0,(nowMs-new Date(row.createdAt).getTime())/86400000);
    const recency=Math.exp(-ageDays/28);
    const score=similarity*.4+row.importance*.18+recency*.14+
      row.emotionalWeight*.1+row.confidence*.08+matches*.01;
    return {...row,score};
  }).filter(row=>terms.length===0 || row.score>.20)
    .sort((a,b)=>b.score-a.score).slice(0,limit);
  const ids=ranked.map(row=>String(row.id));
  if(ids.length){
    const update=db.prepare("UPDATE character_memories SET last_referenced_at=? WHERE id=?");
    const tx=db.transaction((values:string[])=>{for(const id of values)update.run(now(),id);});
    tx(ids);
  }
  return ranked;
}

export function buildMemoryContext(memories:Array<Record<string,unknown>>) {
  return memories.map(item=>"- "+String(item.summary)).join("\\n").slice(0,4500);
}
