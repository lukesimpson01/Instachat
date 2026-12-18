import { db } from "./db.js";

export function isWorldMember(worldId:string,userId:string) {
  return Boolean(db.prepare("SELECT 1 FROM worlds WHERE id=? AND owner_id=?").get(worldId,userId) ||
    db.prepare("SELECT 1 FROM world_members WHERE world_id=? AND user_id=? AND status='active'").get(worldId,userId));
}

export function canReadPost(userId:string,post:{
  ownerId:string;worldId?:string|null;visibility:string;
}) {
  if(post.ownerId===userId) return true;
  if(post.visibility==="private") return false;
  if(post.visibility==="followers" && !db.prepare("SELECT 1 FROM follows WHERE follower_id=? AND following_id=?").get(userId,post.ownerId)) return false;
  if(post.worldId && !isWorldMember(post.worldId,userId)) return false;
  return post.visibility==="public" || post.visibility==="followers";
}

export function canReadStory(userId:string,story:{
  ownerId:string;worldId?:string|null;audience:string;expiresAt:string;
}) {
  if(story.expiresAt<=new Date().toISOString()) return false;
  if(story.ownerId===userId) return true;
  if(story.audience==="private") return false;
  if(story.audience==="followers" && !db.prepare("SELECT 1 FROM follows WHERE follower_id=? AND following_id=?").get(userId,story.ownerId)) return false;
  if(story.worldId && !isWorldMember(story.worldId,userId)) return false;
  return story.audience==="public"||story.audience==="followers";
}

export function canAccessConversation(conversationId:string,userId:string) {
  return Boolean(db.prepare("SELECT 1 FROM conversation_members WHERE conversation_id=? AND actor_type='user' AND actor_id=?").get(conversationId,userId));
}

export function isWorldOwner(worldId:string,userId:string) {
  return Boolean(db.prepare("SELECT 1 FROM worlds WHERE id=? AND owner_id=?").get(worldId,userId));
}
