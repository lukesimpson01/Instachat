import { db, now } from "./db.js";

function clamp(value:number){return Math.max(0,Math.min(100,value));}

export function relationshipLabel(friendship:number,trust:number,rivalry:number) {
  if(rivalry>=68) return "Rival";
  if(friendship>=82 && trust>=65) return "Best friend";
  if(friendship>=65) return "Close friend";
  if(friendship>=38) return "Friend";
  if(friendship>=12) return "Acquaintance";
  return "Stranger";
}

export function adjustRelationship(input:{
  worldId:string;characterId:string;targetId:string;
  friendship?:number;trust?:number;respect?:number;loyalty?:number;rivalry?:number;
}) {
  const stamp=now();
  const previous=db.prepare("SELECT friendship,trust,respect,loyalty,rivalry FROM character_relationships WHERE world_id=? AND character_id=? AND target_id=?")
    .get(input.worldId,input.characterId,input.targetId) as {
      friendship:number;trust:number;respect:number;loyalty:number;rivalry:number;
    }|undefined;
  const friendship=clamp((previous?.friendship??8)+(input.friendship??0));
  const trust=clamp((previous?.trust??8)+(input.trust??0));
  const respect=clamp((previous?.respect??10)+(input.respect??0));
  const loyalty=clamp((previous?.loyalty??5)+(input.loyalty??0));
  const rivalry=clamp((previous?.rivalry??0)+(input.rivalry??0));
  const label=relationshipLabel(friendship,trust,rivalry);
  db.prepare(\`INSERT INTO character_relationships
    (world_id,character_id,target_id,friendship,trust,respect,loyalty,rivalry,label,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(world_id,character_id,target_id) DO UPDATE SET
    friendship=excluded.friendship,trust=excluded.trust,respect=excluded.respect,
    loyalty=excluded.loyalty,rivalry=excluded.rivalry,label=excluded.label,updated_at=excluded.updated_at\`)
    .run(input.worldId,input.characterId,input.targetId,friendship,trust,respect,loyalty,rivalry,label,stamp);
  return {friendship,trust,respect,loyalty,rivalry,label};
}

export function getRelationships(worldId:string,characterId:string) {
  return db.prepare("SELECT target_id AS targetId,friendship,trust,affection,attraction,respect,loyalty,rivalry,label,updated_at AS updatedAt FROM character_relationships WHERE world_id=? AND character_id=? ORDER BY friendship DESC,trust DESC")
    .all(worldId,characterId);
}
