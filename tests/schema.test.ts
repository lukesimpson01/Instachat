import { describe, expect, it } from "vitest";
import { db } from "../server/db";

describe("SQLite schema", () => {
  it("creates the persistent social and simulation tables", () => {
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(row => row.name)
    );
    for (const table of [
      "users", "sessions", "worlds", "characters", "world_characters",
      "posts", "post_likes", "comments", "stories", "conversations",
      "conversation_members", "messages", "social_events", "generation_jobs",
      "generation_events", "ai_provider_configs", "character_memories", "character_relationships"
    ]) expect(tables.has(table), "missing table " + table).toBe(true);
  });

  it("enforces foreign keys for social records", () => {
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
  });
});
