import { describe,expect,it } from "vitest";
import { db,newId,now } from "../server/db";
import { storeMemory,searchMemories } from "../server/memory";

describe("world and conversation-scoped character memory",()=>{
  it("never returns another private conversation's memories",()=>{
    const userId=newId(),worldId=newId(),characterId=newId(),conversationA=newId(),conversationB=newId();
    const stamp=now();
    db.prepare("INSERT INTO users (id,username,display_name,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)").run(userId,"mem_"+userId.slice(0,8),"Memory test","x",stamp,stamp);
    db.prepare('INSERT INTO worlds (id,owner_id,name,description,scenario_json,"current_date","current_time",created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run(worldId,userId,"Memory test world","A world for memory isolation.","{}",stamp.slice(0,10),stamp.slice(11,16),stamp,stamp);
    db.prepare("INSERT INTO characters (id,owner_id,name,username,personality_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").run(characterId,userId,"Memory Character","mem_char_"+characterId.slice(0,6),"{}",stamp,stamp);
    db.prepare("INSERT INTO world_characters (world_id,character_id,joined_at) VALUES(?,?,?)").run(worldId,characterId,stamp);
    storeMemory({characterId,worldId,summary:"The user enjoys creative work and drawing.",sourceType:"test",sourceId:newId(),privacyScope:"world",importance:.7});
    storeMemory({characterId,worldId,summary:"In a private chat we discussed a blue notebook.",sourceType:"test",sourceId:newId(),privacyScope:"conversation",scopeId:conversationA,importance:.9});
    storeMemory({characterId,worldId,summary:"In a different private chat we discussed a secret project.",sourceType:"test",sourceId:newId(),privacyScope:"conversation",scopeId:conversationB,importance:1});
    const result=searchMemories({characterId,worldId,query:"private chat project notebook drawing",conversationId:conversationA});
    const summaries=result.map(row=>String(row.summary));
    expect(summaries.some(v=>v.includes("creative work"))).toBe(true);
    expect(summaries.some(v=>v.includes("blue notebook"))).toBe(true);
    expect(summaries.some(v=>v.includes("secret project"))).toBe(false);
  });
});
