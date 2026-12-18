import { db, newId, now } from "./db.js";

export function awardExperience(input:{
  actorType:"user"|"character";actorId:string;worldId?:string|null;sourceType:string;sourceId:string;amount:number;
}) {
  const amount=Math.max(0,Math.min(100,Math.floor(input.amount)));
  if(!amount) return null;
  const stamp=now();
  const id=newId();
  const transaction=db.transaction(()=>{
    const inserted=db.prepare("INSERT OR IGNORE INTO experience_transactions (id,actor_type,actor_id,world_id,source_type,source_id,amount,created_at) VALUES(?,?,?,?,?,?,?,?)")
      .run(id,input.actorType,input.actorId,input.worldId??null,input.sourceType,input.sourceId,amount,stamp).changes;
    if(!inserted) return null;
    if(input.actorType==="user"){
      db.prepare("INSERT OR IGNORE INTO user_progression (user_id,xp,level,updated_at) VALUES(?,0,1,?)").run(input.actorId,stamp);
      db.prepare("UPDATE user_progression SET xp=xp+?,level=CAST((xp+?)/100 AS INTEGER)+1,updated_at=? WHERE user_id=?")
        .run(amount,amount,stamp,input.actorId);
    } else if(input.worldId){
      db.prepare("INSERT OR IGNORE INTO character_progression (character_id,world_id,xp,level,updated_at) VALUES(?,?,0,1,?)")
        .run(input.actorId,input.worldId,stamp);
      db.prepare("UPDATE character_progression SET xp=xp+?,level=CAST((xp+?)/100 AS INTEGER)+1,updated_at=? WHERE character_id=? AND world_id=?")
        .run(amount,amount,stamp,input.actorId,input.worldId);
    }
    return id;
  });
  return transaction();
}

export function getUserProgression(userId:string) {
  db.prepare("INSERT OR IGNORE INTO user_progression (user_id,xp,level,updated_at) VALUES(?,0,1,?)").run(userId,now());
  return db.prepare("SELECT xp,level,reputation,influence,updated_at AS updatedAt FROM user_progression WHERE user_id=?").get(userId);
}
