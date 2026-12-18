import { describe,expect,it } from "vitest";
import { db,newId,now } from "../server/db";
import { adjustRelationship } from "../server/relationships";

describe("gradual relationship evolution",()=>{
  it("updates relationship scores gradually and clamps them",()=>{
    const userId=newId(),worldId=newId(),characterId=newId(),stamp=now();
    db.prepare("INSERT INTO users (id,username,display_name,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)").run(userId,"rel_"+userId.slice(0,8),"Relationship test","x",stamp,stamp);
    db.prepare('INSERT INTO worlds (id,owner_id,name,description,scenario_json,"current_date","current_time",created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run(worldId,userId,"Relationship world","A test world.","{}",stamp.slice(0,10),stamp.slice(11,16),stamp,stamp);
    db.prepare("INSERT INTO characters (id,owner_id,name,username,personality_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").run(characterId,userId,"Relationship Character","rel_char_"+characterId.slice(0,6),"{}",stamp,stamp);
    const first=adjustRelationship({worldId,characterId,targetId:"user:"+userId,friendship:2,trust:1});
    const second=adjustRelationship({worldId,characterId,targetId:"user:"+userId,friendship:2,trust:1});
    expect(first.friendship).toBe(10);
    expect(second.friendship).toBe(12);
    const capped=adjustRelationship({worldId,characterId,targetId:"user:"+userId,friendship:200,trust:200});
    expect(capped.friendship).toBe(100);
    expect(capped.trust).toBe(100);
  });
});
