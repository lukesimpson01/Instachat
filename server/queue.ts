import { db, newId, now } from "./db.js";

export type BackgroundJobType = "social_event" | "group_chat_burst" | "world_tick" | "memory_consolidation";

export function enqueueJob(type: BackgroundJobType, payload: Record<string, unknown>, dedupeKey: string, delayMs = 0) {
  const stamp = now();
  const available = new Date(Date.now() + Math.max(0, delayMs)).toISOString();
  db.prepare(\`INSERT OR IGNORE INTO background_jobs
    (id,job_type,payload_json,dedupe_key,status,attempts,max_attempts,available_at,created_at,updated_at)
    VALUES(?,?,?,?, 'queued',0,5,?,?,?)\`)
    .run(newId(), type, JSON.stringify(payload), dedupeKey, available, stamp, stamp);
  const row = db.prepare("SELECT id,status FROM background_jobs WHERE dedupe_key=?").get(dedupeKey) as {id:string;status:string}|undefined;
  return row ?? null;
}

export function claimJob() {
  const stamp = now();
  const row = db.prepare(\`SELECT id,job_type AS type,payload_json AS payload,attempts,max_attempts AS maxAttempts
    FROM background_jobs WHERE status='queued' AND available_at<=?
    ORDER BY available_at ASC,created_at ASC LIMIT 1\`).get(stamp) as {
      id:string;type:BackgroundJobType;payload:string;attempts:number;maxAttempts:number;
    }|undefined;
  if (!row) return null;
  const changed = db.prepare("UPDATE background_jobs SET status='running',locked_at=?,updated_at=? WHERE id=? AND status='queued'")
    .run(stamp,stamp,row.id).changes;
  if (!changed) return null;
  return {...row,payload:JSON.parse(row.payload) as Record<string,unknown>};
}

export function completeJob(id: string) {
  db.prepare("UPDATE background_jobs SET status='completed',locked_at=NULL,last_error=NULL,updated_at=? WHERE id=?")
    .run(now(),id);
}

export function failJob(id: string, attempts: number, maxAttempts: number, error: unknown) {
  const message = error instanceof Error ? error.message.slice(0,500) : "Background job failed.";
  const dead = attempts + 1 >= maxAttempts;
  const retryAt = new Date(Date.now() + Math.min(15 * 60_000, 15_000 * Math.pow(2,attempts))).toISOString();
  db.prepare(\`UPDATE background_jobs SET status=?,attempts=attempts+1,available_at=?,
    locked_at=NULL,last_error=?,updated_at=? WHERE id=?\`)
    .run(dead ? "dead_letter" : "queued",retryAt,message,now(),id);
}

export function recoverInterruptedJobs() {
  db.prepare("UPDATE background_jobs SET status='queued',locked_at=NULL,available_at=?,updated_at=? WHERE status='running'")
    .run(now(),now());
}

export function queueStats() {
  return db.prepare("SELECT status,COUNT(*) AS count FROM background_jobs GROUP BY status").all() as Array<{status:string;count:number}>;
}
