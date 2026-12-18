import { z } from "zod";
import { db, newId, now } from "./db.js";
import { generateWithAI, ProviderError } from "./ai.js";
import { researchText } from "./knowledge.js";
import { ensureCharacterSoul } from "./souls.js";
import { calculateGenerationProgress, type GenerationTask } from "./logic.js";

const activeJobs = new Set<string>();
const CharacterSchema = z.object({
  name: z.string().min(1).max(80),
  username: z.string().min(1).max(30).regex(/^[a-zA-Z0-9_.]+$/),
  bio: z.string().max(280).default(""),
  personality: z.string().min(10).max(1800),
  traits: z.array(z.string().max(60)).max(10).default([])
});
const WorldOutputSchema = z.object({
  description: z.string().max(1000).default(""),
  locations: z.array(z.string().max(100)).max(12).default([]),
  characters: z.array(CharacterSchema).min(2).max(12),
  relationships: z.array(z.object({
    from: z.string(), to: z.string(), label: z.string().max(80).default("Acquaintance"),
    friendship: z.number().min(0).max(100).default(20), trust: z.number().min(0).max(100).default(20)
  })).max(30).default([])
});
type WorldOutput = z.infer<typeof WorldOutputSchema>;
const initialTasks: GenerationTask[] = [
  { id: "scenario", label: "Interpreting your scenario", weight: 10, status: "pending", progress: 0 },
  { id: "world_structure", label: "Building world structure", weight: 15, status: "pending", progress: 0 },
  { id: "character_generation", label: "Creating original characters", weight: 35, status: "pending", progress: 0 },
  { id: "relationship_generation", label: "Connecting initial relationships", weight: 20, status: "pending", progress: 0 },
  { id: "social_initialisation", label: "Preparing the social timeline", weight: 10, status: "pending", progress: 0 },
  { id: "finalisation", label: "Saving your world", weight: 10, status: "pending", progress: 0 }
];

function emit(jobId: string, payload: Record<string, unknown>) {
  db.prepare("INSERT INTO generation_events(job_id,event_json,created_at) VALUES(?,?,?)").run(jobId, JSON.stringify(payload), now());
}
function updateJob(jobId: string, patch: { status?: string; stage?: string; error?: string | null; output?: WorldOutput }, taskId?: string, taskStatus?: GenerationTask["status"], taskError?: string) {
  const row = db.prepare("SELECT tasks_json FROM generation_jobs WHERE id=?").get(jobId) as { tasks_json: string } | undefined;
  if (!row) return;
  const tasks = JSON.parse(row.tasks_json) as GenerationTask[];
  if (taskId) {
    const task = tasks.find(item => item.id === taskId);
    if (task) {
      task.status = taskStatus ?? task.status;
      task.progress = taskStatus === "completed" ? 100 : taskStatus === "running" ? 0 : task.progress;
      if (taskError) task.error = taskError;
    }
  }
  const progress = calculateGenerationProgress(tasks);
  db.prepare("UPDATE generation_jobs SET status=COALESCE(?,status),stage=COALESCE(?,stage),progress=?,tasks_json=?,error=?,output_json=COALESCE(?,output_json),updated_at=? WHERE id=?")
    .run(patch.status ?? null, patch.stage ?? null, progress, JSON.stringify(tasks), patch.error === undefined ? null : patch.error, patch.output ? JSON.stringify(patch.output) : null, now(), jobId);
  emit(jobId, { type: "snapshot", job: getGenerationJob(jobId) });
}
export function getGenerationJob(jobId: string) {
  const row = db.prepare("SELECT id,world_id AS worldId,status,stage,progress,tasks_json AS tasks,error,created_at AS createdAt,updated_at AS updatedAt FROM generation_jobs WHERE id=?")
    .get(jobId) as { id: string; worldId: string; status: string; stage: string; progress: number; tasks: string; error: string | null; createdAt: string; updatedAt: string } | undefined;
  if (!row) return null;
  return { ...row, tasks: JSON.parse(row.tasks) as GenerationTask[] };
}
export function createGenerationJob(ownerId: string, worldId: string) {
  const id = newId();
  const stamp = now();
  db.prepare("INSERT INTO generation_jobs (id,owner_id,world_id,status,stage,progress,tasks_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(id, ownerId, worldId, "queued", "scenario", 0, JSON.stringify(initialTasks), stamp, stamp);
  emit(id, { type: "created", job: getGenerationJob(id) });
  enqueueGeneration(id);
  return getGenerationJob(id);
}
export function retryGenerationJob(jobId: string, ownerId: string) {
  const changed = db.prepare("UPDATE generation_jobs SET status='queued',error=NULL,updated_at=? WHERE id=? AND owner_id=? AND status IN ('failed','blocked')")
    .run(now(), jobId, ownerId).changes;
  if (!changed) return null;
  const row = db.prepare("SELECT tasks_json FROM generation_jobs WHERE id=?").get(jobId) as { tasks_json: string };
  const tasks = JSON.parse(row.tasks_json) as GenerationTask[];
  for (const task of tasks) if (task.status !== "completed") {
    task.status = "pending"; task.progress = 0; delete task.error;
  }
  db.prepare("UPDATE generation_jobs SET tasks_json=? WHERE id=?").run(JSON.stringify(tasks), jobId);
  emit(jobId, { type: "retry", job: getGenerationJob(jobId) });
  enqueueGeneration(jobId);
  return getGenerationJob(jobId);
}
export function enqueueGeneration(jobId: string) {
  if (activeJobs.has(jobId)) return;
  activeJobs.add(jobId);
  setImmediate(() => { void runGeneration(jobId).finally(() => activeJobs.delete(jobId)); });
}
function parseJsonResponse(raw: string): unknown {
  const trimmed = raw.trim().replace(/^[\x60]{3}(?:json)?\s*/i, "").replace(/\s*[\x60]{3}$/, "");
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first < 0 || last <= first) throw new Error("The model response did not contain a complete JSON object.");
  return JSON.parse(trimmed.slice(first, last + 1)) as unknown;
}

async function runGeneration(jobId: string) {
  const base = db.prepare("SELECT j.owner_id AS ownerId,j.world_id AS worldId,j.status,w.name,w.description,w.scenario_json AS scenario FROM generation_jobs j JOIN worlds w ON w.id=j.world_id WHERE j.id=?")
    .get(jobId) as { ownerId: string; worldId: string; status: string; name: string; description: string; scenario: string } | undefined;
  if (!base || base.status === "completed" || base.status === "cancelled") return;
  try {
    updateJob(jobId, { status: "running", stage: "scenario", error: null }, "scenario", "running");
    updateJob(jobId, {}, "scenario", "completed");
    updateJob(jobId, { stage: "world_structure" }, "world_structure", "running");

    let output: WorldOutput;
    const saved = db.prepare("SELECT output_json FROM generation_jobs WHERE id=?").get(jobId) as { output_json: string | null };
    if (saved.output_json) {
      output = WorldOutputSchema.parse(JSON.parse(saved.output_json));
    } else {
      const scenario = JSON.parse(base.scenario) as Record<string, unknown>;
      const selectedIds = Array.isArray(scenario.selectedCharacterIds) ? scenario.selectedCharacterIds.filter((id): id is string => typeof id === "string").slice(0,40) : [];
      const requestedNames = Array.isArray(scenario.requestedCharacterNames) ? scenario.requestedCharacterNames.filter((name): name is string => typeof name === "string").slice(0,12) : [];
      const selectedRows = selectedIds.length ? db.prepare("SELECT id,name,username,bio,personality_json AS personality FROM characters WHERE owner_id=? AND id IN ("+selectedIds.map(()=>"?").join(",")+")").all(base.ownerId,...selectedIds) as Array<{id:string;name:string;username:string;bio:string;personality:string}> : [];
      const joinSelected = db.prepare("INSERT OR IGNORE INTO world_characters (world_id,character_id,role,local_context_json,joined_at) VALUES(?,?,'main','{}',?)");
      for (const character of selectedRows) joinSelected.run(base.worldId,character.id,now());
      const researched = requestedNames.length ? await researchText(base.ownerId,requestedNames.join("\\n"),requestedNames) : [];
      const prompt = [
        "Create a grounded, internally consistent fictional social world from the user scenario below.",
        "Existing selected characters (include them in the world but do not recreate them): " + JSON.stringify(selectedRows.map(({name,username,bio})=>({name,username,bio}))),
        "User-requested character names to research and generate where relevant: " + JSON.stringify(requestedNames),
        "Public research for requested names: " + JSON.stringify(researched).slice(0,4500),
        "Return only valid JSON matching this schema: {description:string,locations:string[],characters:[{name,username,bio,personality,traits:string[]}],relationships:[{from,to,label,friendship:0-100,trust:0-100}]}",
        "Create 4 to 7 distinct original characters with non-overlapping names and usernames. Make personalities actionable and socially differentiated.",
        "Make locations and relationships consistent with the scenario. Do not invent real people. Keep bios concise and personalities detailed.",
        "World name: " + base.name,
        "Scenario: " + base.description,
        "Structured context: " + JSON.stringify(scenario).slice(0, 8000)
      ].join("\n\n");
      const completion = await generateWithAI(base.ownerId, "world_generation", [
        { role: "system", content: "You are a structured world-building engine. Output valid JSON only. Follow the requested schema exactly." },
        { role: "user", content: prompt }
      ], true);
      output = WorldOutputSchema.parse(parseJsonResponse(completion.content));
      db.prepare("UPDATE generation_jobs SET output_json=? WHERE id=?").run(JSON.stringify(output), jobId);
    }

    updateJob(jobId, { stage: "world_structure" }, "world_structure", "completed");
    updateJob(jobId, { stage: "character_generation" }, "character_generation", "running");
    const existingNames = new Set((db.prepare("SELECT c.name FROM characters c JOIN world_characters wc ON wc.character_id=c.id WHERE wc.world_id=?").all(base.worldId) as Array<{name:string}>).map(row=>row.name.toLowerCase()));
    const createCharacter = db.prepare("INSERT INTO characters (id,owner_id,name,username,bio,avatar_url,kind,personality_json,created_at,updated_at) VALUES(?,?,?,?,?,NULL,'original',?,?,?)");
    const joinWorld = db.prepare("INSERT OR IGNORE INTO world_characters (world_id,character_id,role,local_context_json,joined_at) VALUES(?,?,'main','{}',?)");
    db.transaction(() => {
      for (const character of output.characters) {
        if (existingNames.has(character.name.toLowerCase())) continue;
        const characterId = newId();
        createCharacter.run(characterId, base.ownerId, character.name, character.username, character.bio, JSON.stringify({ description: character.personality, traits: character.traits }), now(), now());
        joinWorld.run(base.worldId, characterId, now());
        existingNames.add(character.name.toLowerCase());
      }
    })();
    updateJob(jobId, { stage: "character_generation" }, "character_generation", "completed");
    updateJob(jobId, { stage: "relationship_generation" }, "relationship_generation", "running");
    const rows = db.prepare("SELECT c.id,c.name FROM characters c JOIN world_characters wc ON wc.character_id=c.id WHERE wc.world_id=? AND c.owner_id=?")
      .all(base.worldId, base.ownerId) as Array<{ id: string; name: string }>;
    const byName = new Map(rows.map(row => [row.name.toLowerCase(), row.id]));
    const insertRelationship = db.prepare("INSERT OR IGNORE INTO character_relationships (world_id,character_id,target_id,friendship,trust,label,updated_at) VALUES(?,?,?,?,?,?,?)");
    db.transaction(() => {
      for (const relation of output.relationships) {
        const from = byName.get(relation.from.toLowerCase());
        const to = byName.get(relation.to.toLowerCase());
        if (from && to && from !== to) insertRelationship.run(base.worldId, from, to, relation.friendship, relation.trust, relation.label, now());
      }
    })();
    const initialCharacters=db.prepare("SELECT c.id,c.name,c.username,c.bio,c.avatar_url AS avatarUrl,c.kind,c.personality_json AS personality,c.social_links_json AS socialLinks,wc.role,wc.local_context_json AS localContext FROM characters c JOIN world_characters wc ON wc.character_id=c.id WHERE wc.world_id=? ORDER BY c.name")
      .all(base.worldId);
    for(const character of initialCharacters as Array<{id:string}>){
      ensureCharacterSoul(base.worldId,character.id,base.ownerId);
    }
    const initialRelationships=db.prepare("SELECT character_id AS characterId,target_id AS targetId,friendship,trust,affection,attraction,respect,loyalty,rivalry,label FROM character_relationships WHERE world_id=?")
      .all(base.worldId);
    const initialAutonomy=db.prepare("SELECT * FROM character_autonomy WHERE world_id=?").all(base.worldId);
    const existingSnapshot=db.prepare("SELECT 1 FROM world_initial_snapshots WHERE world_id=?").get(base.worldId);
    if(!existingSnapshot){
      const initialWorld=db.prepare('SELECT name,description,scenario_json AS scenario,"current_date" AS currentDate,"current_time" AS currentTime,day_number AS dayNumber,paused,time_scale AS timeScale FROM worlds WHERE id=?')
        .get(base.worldId);
      db.prepare("INSERT INTO world_initial_snapshots (world_id,snapshot_json,created_at,updated_at) VALUES(?,?,?,?)")
        .run(base.worldId,JSON.stringify({world:initialWorld,characters:initialCharacters,relationships:initialRelationships,autonomy:initialAutonomy}),now(),now());
    }
    updateJob(jobId, { stage: "relationship_generation" }, "relationship_generation", "completed");
    updateJob(jobId, { stage: "social_initialisation" }, "social_initialisation", "running");
    const scenario = JSON.parse(base.scenario) as Record<string, unknown>;
    scenario.locations = output.locations;
    scenario.description = output.description || base.description;
    db.prepare("UPDATE worlds SET scenario_json=?,description=?,updated_at=? WHERE id=?").run(JSON.stringify(scenario), scenario.description, now(), base.worldId);
    updateJob(jobId, { stage: "social_initialisation" }, "social_initialisation", "completed");
    updateJob(jobId, { stage: "finalisation" }, "finalisation", "running");
    updateJob(jobId, { status: "completed", stage: "complete", output }, "finalisation", "completed");
    emit(jobId, { type: "complete", job: getGenerationJob(jobId) });
  } catch (error) {
    const message = error instanceof Error ? error.message : "World generation failed unexpectedly.";
    const blocked = error instanceof ProviderError && error.code === "PROVIDER_NOT_CONFIGURED";
    updateJob(jobId, { status: blocked ? "blocked" : "failed", stage: "error", error: message });
    emit(jobId, { type: "error", message, job: getGenerationJob(jobId) });
  }
}
export function resumePendingGenerations() {
  const rows = db.prepare("SELECT id FROM generation_jobs WHERE status IN ('queued','running')").all() as Array<{ id: string }>;
  for (const row of rows) {
    db.prepare("UPDATE generation_jobs SET status='queued',updated_at=? WHERE id=?").run(now(), row.id);
    enqueueGeneration(row.id);
  }
}
export function streamEvents(jobId: string, after: number) {
  return db.prepare("SELECT seq,event_json AS event,created_at AS createdAt FROM generation_events WHERE job_id=? AND seq>? ORDER BY seq ASC LIMIT 100")
    .all(jobId, after) as Array<{ seq: number; event: string; createdAt: string }>;
}
