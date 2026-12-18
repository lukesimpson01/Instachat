import { claimJob, completeJob, enqueueJob, failJob, recoverInterruptedJobs } from "./queue.js";
import { processSocialEvent } from "./social-engine.js";
import { runGroupChatBurst } from "./group-chat.js";
import { runAutonomousWorldTick } from "./simulation.js";
import { db, now } from "./db.js";

let active=false;
let timer:NodeJS.Timeout|undefined;

async function advanceWorldSimulation(worldId:string,tickKey:string) {
  const world=db.prepare("SELECT owner_id AS ownerId,paused,time_scale AS timeScale FROM worlds WHERE id=?").get(worldId) as {
    ownerId:string;paused:number;timeScale:number;
  }|undefined;
  if(!world||world.paused) return;
  const claimed=db.prepare("INSERT OR IGNORE INTO world_tick_records (world_id,tick_key,created_at) VALUES(?,?,?)").run(worldId,tickKey,now()).changes;
  if(!claimed) return;
  const settings=db.prepare("SELECT settings_json AS settings FROM world_settings WHERE world_id=?").get(worldId) as {settings:string}|undefined;
  const config=settings?JSON.parse(settings.settings) as {clockEnabled?:boolean;realMinutesPerGameHour?:number}:{};
  if(config.clockEnabled===false) return;
  const realMinutesPerGameHour=Math.max(1,Math.min(1440,Number(config.realMinutesPerGameHour??60)));
  const gameMinutes=Math.max(.25,Math.min(60,60/realMinutesPerGameHour*world.timeScale));
  const previous=db.prepare('SELECT "current_date" AS date,"current_time" AS time,day_number AS dayNumber FROM worlds WHERE id=?').get(worldId) as {
    date:string;time:string;dayNumber:number;
  }|undefined;
  if(!previous) return;
  const current=new Date(previous.date+"T"+previous.time+":00.000Z");
  if(Number.isNaN(current.getTime())) return;
  current.setUTCMinutes(current.getUTCMinutes()+gameMinutes);
  db.prepare('UPDATE worlds SET "current_date"=?,"current_time"=?,day_number=?,updated_at=? WHERE id=?')
    .run(current.toISOString().slice(0,10),current.toISOString().slice(11,16),
      previous.dayNumber+(current.toISOString().slice(0,10)!==previous.date?1:0),now(),worldId);
}

async function consolidateRecentMemories(worldId:string) {
  if(!worldId) return;
  const duplicates=db.prepare(`SELECT character_id AS characterId,summary,COUNT(*) AS count
    FROM character_memories WHERE world_id=? AND privacy_scope='world'
    GROUP BY character_id,summary HAVING COUNT(*)>1 LIMIT 100`).all(worldId) as Array<{characterId:string;summary:string}>;
  const remove=db.prepare(`DELETE FROM character_memories WHERE id IN (
    SELECT id FROM character_memories WHERE character_id=? AND world_id=? AND summary=?
    ORDER BY created_at ASC LIMIT -1 OFFSET 1)`);
  for(const row of duplicates) remove.run(row.characterId,worldId,row.summary);
}

async function runOne() {
  const job=claimJob();
  if(!job) return false;
  try {
    if(job.type==="social_event") {
      const eventId=String(job.payload.eventId??"");
      if(eventId) await processSocialEvent(eventId);
    } else if(job.type==="group_chat_burst") {
      const conversationId=String(job.payload.conversationId??"");
      if(conversationId) await runGroupChatBurst(conversationId,Boolean(job.payload.force));
    } else if(job.type==="world_tick") {
      const worldId=String(job.payload.worldId??"");
      if(worldId) { await advanceWorldSimulation(worldId,String(job.payload.tickKey??Math.floor(Date.now()/60000))); await runAutonomousWorldTick(worldId); }
    } else if(job.type==="memory_consolidation") {
      await consolidateRecentMemories(String(job.payload.worldId??""));
    }
    completeJob(job.id);
  } catch(error) {
    failJob(job.id,job.attempts,job.maxAttempts,error);
  }
  return true;
}

function discoverNewWork() {
  const pending=db.prepare("SELECT id FROM social_events WHERE processing_status='queued' AND event_type IN ('post.created','comment.created','story.published') ORDER BY created_at ASC LIMIT 50")
    .all() as Array<{id:string}>;
  for(const event of pending) enqueueJob("social_event",{eventId:event.id},"social-event:"+event.id);
  const bucket=Math.floor(Date.now()/60000);
  const worlds=db.prepare("SELECT id FROM worlds WHERE paused=0").all() as Array<{id:string}>;
  for(const world of worlds) enqueueJob("world_tick",{worldId:world.id,tickKey:String(bucket)},"world-tick:"+world.id+":"+bucket);
  const groups=db.prepare(`SELECT g.conversation_id AS conversationId FROM group_chat_settings g
    JOIN conversations c ON c.id=g.conversation_id
    WHERE g.autonomous=1 AND g.paused=0 AND g.next_run_at IS NOT NULL AND g.next_run_at<=?
    AND c.updated_at>datetime('now','-6 hour') LIMIT 20`).all(now()) as Array<{conversationId:string}>;
  for(const group of groups) enqueueJob("group_chat_burst",{conversationId:group.conversationId},"group-burst:"+group.conversationId+":"+bucket);
}

export function startWorkers() {
  if(active) return;
  active=true;
  recoverInterruptedJobs();
  discoverNewWork();
  timer=setInterval(()=>{
    discoverNewWork();
    void (async()=>{for(let i=0;i<6;i++) if(!(await runOne())) break;})();
  },1500);
  timer.unref();
}

export function stopWorkers() {
  active=false;
  if(timer) clearInterval(timer);
  timer=undefined;
}
