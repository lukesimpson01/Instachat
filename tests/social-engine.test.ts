import { describe,expect,it } from "vitest";
import { db,newId,now } from "../server/db";
import { processSocialEvent } from "../server/social-engine";

describe("autonomous social privacy gate",()=>{
  it("blocks a private post before a character can observe it",async()=>{
    const ownerId=newId(),worldId=newId(),characterId=newId(),postId=newId(),eventId=newId(),stamp=now();
    db.prepare("INSERT INTO users (id,username,display_name,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)")
      .run(ownerId,"event_"+ownerId.slice(0,8),"Event owner","x",stamp,stamp);
    db.prepare('INSERT INTO worlds (id,owner_id,name,description,scenario_json,"current_date","current_time",created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(worldId,ownerId,"Event world","Privacy gate test.","{}",stamp.slice(0,10),stamp.slice(11,16),stamp,stamp);
    db.prepare("INSERT INTO characters (id,owner_id,name,username,personality_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
      .run(characterId,ownerId,"Private Observer","private_observer_"+characterId.slice(0,6),"{}",stamp,stamp);
    db.prepare("INSERT INTO world_characters (world_id,character_id,joined_at) VALUES(?,?,?)").run(worldId,characterId,stamp);
    db.prepare("INSERT INTO posts (id,owner_id,world_id,content,visibility,created_at,updated_at) VALUES(?,?,?,'private note','private',?,?)")
      .run(postId,ownerId,worldId,stamp,stamp);
    db.prepare("INSERT INTO social_events (id,world_id,actor_type,actor_id,event_type,entity_id,visibility,metadata_json,created_at) VALUES(?,?,'user',?,'post.created',?,'private','{}',?)")
      .run(eventId,worldId,ownerId,postId,stamp);

    await processSocialEvent(eventId);

    const event=db.prepare("SELECT processing_status AS status FROM social_events WHERE id=?").get(eventId) as {status:string};
    const deliveryCount=(db.prepare("SELECT COUNT(*) AS count FROM social_event_deliveries WHERE event_id=?").get(eventId) as {count:number}).count;
    expect(event.status).toBe("blocked");
    expect(deliveryCount).toBe(0);
  });
});
