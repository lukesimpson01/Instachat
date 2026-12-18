import { describe,expect,it } from "vitest";
import { db,newId,now } from "../server/db";
import { canReadPost,isWorldMember } from "../server/permissions";

describe("world and post privacy",()=>{
  it("keeps world posts hidden until a user is a world member",()=>{
    const owner=newId(),member=newId(),outsider=newId(),world=newId(),stamp=now();
    for(const [id,username] of [[owner,"own_"],[member,"mem_"],[outsider,"out_"]] as const){
      db.prepare("INSERT INTO users (id,username,display_name,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)").run(id,username+id.slice(0,8),username,"x",stamp,stamp);
    }
    db.prepare('INSERT INTO worlds (id,owner_id,name,description,scenario_json,"current_date","current_time",created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run(world,owner,"Private world","World privacy test.","{}",stamp.slice(0,10),stamp.slice(11,16),stamp,stamp);
    expect(isWorldMember(world,owner)).toBe(true);
    expect(isWorldMember(world,outsider)).toBe(false);
    const post={ownerId:owner,worldId:world,visibility:"public"};
    expect(canReadPost(member,post)).toBe(false);
    db.prepare("INSERT INTO world_members (world_id,user_id,role,status,joined_at) VALUES(?,?,'member','active',?)").run(world,member,stamp);
    expect(canReadPost(member,post)).toBe(true);
    expect(canReadPost(outsider,post)).toBe(false);
  });

  it("does not let a stranger read a private post",()=>{
    const owner=newId(),outsider=newId(),stamp=now();
    for(const [id,prefix] of [[owner,"priv_"],[outsider,"str_"]] as const){
      db.prepare("INSERT INTO users (id,username,display_name,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)").run(id,prefix+id.slice(0,8),prefix,"x",stamp,stamp);
    }
    expect(canReadPost(outsider,{ownerId:owner,visibility:"private"})).toBe(false);
    expect(canReadPost(owner,{ownerId:owner,visibility:"private"})).toBe(true);
  });
});
