import { mkdir,readFile,writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { db,now } from "./db.js";

type CharacterIdentity={name:string;username:string;bio:string;personality:string;socialLinks:string};
function soulPath(ownerId:string,worldId:string,characterId:string){
  return resolve(process.env.DATA_DIR??"./data","worlds",worldId,"characters",characterId,"soul.md");
}
function safeJson(value:string):Record<string,unknown>{
  try{return JSON.parse(value) as Record<string,unknown>;}catch{return {};}
}
function initialSoul(identity:CharacterIdentity,worldId:string){
  const personality=safeJson(identity.personality);
  const links=safeJson(identity.socialLinks);
  const traits=Array.isArray(personality.traits)?personality.traits.map(String).join(", "):"Not yet established";
  return [
    "# Character soul",
    "",
    "## Identity",
    "- Name: "+identity.name,
    "- Username: @"+identity.username,
    "- World ID: "+worldId,
    "- Bio: "+(identity.bio||"No biography yet."),
    "- Personality: "+String(personality.description??"Develop a distinctive, consistent voice from lived experience."),
    "- Traits: "+traits,
    "- Public reference links: "+(Object.keys(links).length?JSON.stringify(links):"None supplied"),
    "",
    "## Core continuity",
    "- Remain a distinct fictional person with your own preferences, boundaries, voice and agency.",
    "- Treat world events, posts, comments, stories and conversations as one continuous life.",
    "- Remember what you said, what others said, promises, disagreements, apologies and unresolved situations.",
    "- React consistently to the user's behaviour and to other characters' behaviour; do not reset your feelings between surfaces.",
    "- Never claim that fictional actions changed a real social-media account or external service.",
    "",
    "## Long-term memories",
    "- Your life in this world begins here. Add meaningful experiences below as they happen.",
    "",
    "## Current behavioural direction",
    "- No special direction is active."
  ].join("\n");
}
async function writeSoulFile(ownerId:string,worldId:string,characterId:string,content:string){
  const path=soulPath(ownerId,worldId,characterId);
  await mkdir(resolve(path,".."),{recursive:true});
  await writeFile(path,content+"\n","utf8");
}
export function ensureCharacterSoul(worldId:string,characterId:string,ownerId?:string){
  const character=db.prepare("SELECT c.owner_id AS ownerId,c.name,c.username,c.bio,c.personality_json AS personality,c.social_links_json AS socialLinks FROM characters c JOIN world_characters wc ON wc.character_id=c.id WHERE c.id=? AND wc.world_id=?")
    .get(characterId,worldId) as (CharacterIdentity&{ownerId:string})|undefined;
  if(!character)return null;
  const resolvedOwner=ownerId??character.ownerId;
  const existing=db.prepare("SELECT content,revision FROM character_souls WHERE world_id=? AND character_id=?")
    .get(worldId,characterId) as {content:string;revision:number}|undefined;
  const content=existing?.content??initialSoul(character,worldId);
  db.prepare("INSERT INTO character_souls (world_id,character_id,owner_id,content,revision,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(world_id,character_id) DO UPDATE SET owner_id=excluded.owner_id,content=COALESCE(character_souls.content,excluded.content),updated_at=excluded.updated_at")
    .run(worldId,characterId,resolvedOwner,content,existing?.revision??1,now());
  void writeSoulFile(resolvedOwner,worldId,characterId,content).catch(()=>undefined);
  return content;
}
export function readCharacterSoul(worldId:string,characterId:string){
  const row=db.prepare("SELECT content FROM character_souls WHERE world_id=? AND character_id=?").get(worldId,characterId) as {content:string}|undefined;
  if(row)return row.content;
  return ensureCharacterSoul(worldId,characterId)??"";
}
export function rememberInSoul(input:{worldId:string;characterId:string;summary:string;ownerId?:string}){
  const base=readCharacterSoul(input.worldId,input.characterId);
  if(!base)return;
  const summary=input.summary.trim().replace(/[\r\n]+/g," ").slice(0,420);
  if(!summary)return;
  const heading="## Long-term memories";
  const before=base.split(heading)[0];
  const existing=base.includes(heading)?base.slice(base.indexOf(heading)+heading.length).trim().split("\n").filter(Boolean):[];
  const line="- ["+now().slice(0,16).replace("T"," ")+"] "+summary;
  const next=[...existing.filter(item=>item!==line),line].slice(-36);
  const nextContent=before+heading+"\n"+next.join("\n");
  saveSoul(input.worldId,input.characterId,nextContent,input.ownerId);
}
export function addSoulDirective(input:{worldId:string;characterId:string;directive:string;ownerId?:string}){
  let base=readCharacterSoul(input.worldId,input.characterId);
  if(!base)return;
  const heading="## Current behavioural direction";
  const prefix=base.split(heading)[0];
  const current=base.includes(heading)?base.slice(base.indexOf(heading)+heading.length).trim().split("\n").filter(Boolean):[];
  const clean=input.directive.trim().replace(/[\r\n]+/g," ").slice(0,500);
  const next=[...current.filter(item=>!item.includes(clean)),"- "+clean].slice(-8);
  saveSoul(input.worldId,input.characterId,prefix+heading+"\n"+next.join("\n"),input.ownerId);
}
export function resetCharacterSoul(worldId:string,characterId:string,ownerId?:string){
  const character=db.prepare("SELECT c.owner_id AS ownerId,c.name,c.username,c.bio,c.personality_json AS personality,c.social_links_json AS socialLinks FROM characters c JOIN world_characters wc ON wc.character_id=c.id WHERE c.id=? AND wc.world_id=?")
    .get(characterId,worldId) as (CharacterIdentity&{ownerId:string})|undefined;
  if(!character)return;
  const content=initialSoul(character,worldId);
  saveSoul(worldId,characterId,content,ownerId??character.ownerId);
}
function saveSoul(worldId:string,characterId:string,content:string,ownerId?:string){
  const character=db.prepare("SELECT owner_id AS ownerId FROM characters WHERE id=?").get(characterId) as {ownerId:string}|undefined;
  const resolvedOwner=ownerId??character?.ownerId;
  if(!resolvedOwner)return;
  const stamp=now();
  db.prepare("INSERT INTO character_souls (world_id,character_id,owner_id,content,revision,updated_at) VALUES(?,?,?,?,1,?) ON CONFLICT(world_id,character_id) DO UPDATE SET content=excluded.content,revision=character_souls.revision+1,updated_at=excluded.updated_at")
    .run(worldId,characterId,resolvedOwner,content,stamp);
  void writeSoulFile(resolvedOwner,worldId,characterId,content).catch(()=>undefined);
}
export function promoteCharacter(worldId:string,characterId:string,ownerId:string,reason:string){
  const row=db.prepare("SELECT role FROM world_characters WHERE world_id=? AND character_id=?").get(worldId,characterId) as {role:string}|undefined;
  if(!row)return false;
  if(row.role!=="main"){
    db.prepare("UPDATE world_characters SET role='main' WHERE world_id=? AND character_id=?").run(worldId,characterId);
    db.prepare("INSERT OR IGNORE INTO character_promotions (id,world_id,character_id,reason,promoted_at) VALUES(?,?,?,?,?)")
      .run(crypto.randomUUID(),worldId,characterId,reason.slice(0,300),now());
    rememberInSoul({worldId,characterId,summary:"I became a recurring main character in this world because "+reason+".",ownerId});
  }
  ensureCharacterSoul(worldId,characterId,ownerId);
  db.prepare("INSERT INTO character_autonomy (world_id,character_id,sociability,initiative,posting_frequency,comment_frequency,messaging_frequency,group_participation,preferred_topics_json,enabled,updated_at) VALUES(?,?,72,74,45,65,55,65,'[]',1,?) ON CONFLICT(world_id,character_id) DO UPDATE SET sociability=MAX(sociability,65),initiative=MAX(initiative,65),enabled=1,updated_at=excluded.updated_at")
    .run(worldId,characterId,now());
  return true;
}
