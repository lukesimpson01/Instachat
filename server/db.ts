import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const databasePath = resolve(process.env.SQLITE_PATH ?? "./data/instachat.sqlite");
mkdirSync(dirname(databasePath), { recursive: true });
export const db = new Database(databasePath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.pragma("busy_timeout = 5000");
db.pragma("synchronous = FULL");
db.exec(`
  CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY,username TEXT NOT NULL COLLATE NOCASE UNIQUE,display_name TEXT NOT NULL,bio TEXT NOT NULL DEFAULT '',avatar_url TEXT,password_hash TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires_at TEXT NOT NULL,created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS worlds (id TEXT PRIMARY KEY,owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,name TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',scenario_json TEXT NOT NULL,current_date TEXT NOT NULL,current_time TEXT NOT NULL,day_number INTEGER NOT NULL DEFAULT 1,paused INTEGER NOT NULL DEFAULT 0,time_scale REAL NOT NULL DEFAULT 1,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS world_profiles (world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,username TEXT NOT NULL COLLATE NOCASE,display_name TEXT NOT NULL,bio TEXT NOT NULL DEFAULT '',avatar_url TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(world_id,user_id),UNIQUE(world_id,username));
  CREATE TABLE IF NOT EXISTS characters (id TEXT PRIMARY KEY,owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,name TEXT NOT NULL,username TEXT NOT NULL,bio TEXT NOT NULL DEFAULT '',avatar_url TEXT,kind TEXT NOT NULL DEFAULT 'original',personality_json TEXT NOT NULL DEFAULT '{}',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS world_characters (world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,role TEXT NOT NULL DEFAULT 'member',local_context_json TEXT NOT NULL DEFAULT '{}',joined_at TEXT NOT NULL,PRIMARY KEY(world_id,character_id));
  CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY,owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,world_id TEXT REFERENCES worlds(id) ON DELETE CASCADE,content TEXT NOT NULL,visibility TEXT NOT NULL DEFAULT 'public',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS post_likes (post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,created_at TEXT NOT NULL,PRIMARY KEY(post_id,user_id));
  CREATE TABLE IF NOT EXISTS saved_posts (post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,created_at TEXT NOT NULL,PRIMARY KEY(post_id,user_id));
  CREATE TABLE IF NOT EXISTS comments (id TEXT PRIMARY KEY,post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,parent_id TEXT REFERENCES comments(id) ON DELETE CASCADE,content TEXT NOT NULL,created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS follows (follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,following_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,created_at TEXT NOT NULL,PRIMARY KEY(follower_id,following_id),CHECK(follower_id <> following_id));
  CREATE TABLE IF NOT EXISTS stories (id TEXT PRIMARY KEY,owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,world_id TEXT REFERENCES worlds(id) ON DELETE CASCADE,content TEXT NOT NULL,background TEXT NOT NULL DEFAULT '#1877F2',audience TEXT NOT NULL DEFAULT 'public',expires_at TEXT NOT NULL,created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY,world_id TEXT REFERENCES worlds(id) ON DELETE CASCADE,title TEXT NOT NULL DEFAULT '',kind TEXT NOT NULL DEFAULT 'direct',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS conversation_members (conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,actor_type TEXT NOT NULL CHECK(actor_type IN ('user','character')),actor_id TEXT NOT NULL,joined_at TEXT NOT NULL,PRIMARY KEY(conversation_id,actor_type,actor_id));
  CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,sender_type TEXT NOT NULL CHECK(sender_type IN ('user','character')),sender_id TEXT NOT NULL,content TEXT NOT NULL,shared_type TEXT,shared_id TEXT,created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS social_events (id TEXT PRIMARY KEY,world_id TEXT REFERENCES worlds(id) ON DELETE CASCADE,actor_type TEXT NOT NULL,actor_id TEXT NOT NULL,event_type TEXT NOT NULL,entity_id TEXT,visibility TEXT NOT NULL DEFAULT 'public',metadata_json TEXT NOT NULL DEFAULT '{}',created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,actor_type TEXT NOT NULL,actor_id TEXT NOT NULL,kind TEXT NOT NULL,entity_id TEXT,message TEXT NOT NULL,read_at TEXT,created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS generation_jobs (id TEXT PRIMARY KEY,owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,status TEXT NOT NULL,stage TEXT NOT NULL,progress INTEGER NOT NULL DEFAULT 0,tasks_json TEXT NOT NULL,output_json TEXT,error TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS generation_events (seq INTEGER PRIMARY KEY AUTOINCREMENT,job_id TEXT NOT NULL REFERENCES generation_jobs(id) ON DELETE CASCADE,event_json TEXT NOT NULL,created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS ai_provider_configs (id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,provider_id TEXT NOT NULL,label TEXT NOT NULL,encrypted_api_key TEXT NOT NULL,masked_key TEXT NOT NULL,base_url TEXT NOT NULL,model TEXT NOT NULL,is_default INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(user_id,provider_id,label));
  CREATE TABLE IF NOT EXISTS ai_usage_logs (id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,provider_id TEXT NOT NULL,model TEXT NOT NULL,task TEXT NOT NULL,input_tokens INTEGER,output_tokens INTEGER,duration_ms INTEGER NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS character_memories (id TEXT PRIMARY KEY,character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,summary TEXT NOT NULL,source_type TEXT NOT NULL,source_id TEXT NOT NULL,importance REAL NOT NULL DEFAULT 0.5,emotional_weight REAL NOT NULL DEFAULT 0,created_at TEXT NOT NULL,last_referenced_at TEXT);
  CREATE TABLE IF NOT EXISTS character_relationships (world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,target_id TEXT NOT NULL,friendship REAL NOT NULL DEFAULT 0,trust REAL NOT NULL DEFAULT 0,affection REAL NOT NULL DEFAULT 0,attraction REAL NOT NULL DEFAULT 0,respect REAL NOT NULL DEFAULT 0,loyalty REAL NOT NULL DEFAULT 0,rivalry REAL NOT NULL DEFAULT 0,label TEXT NOT NULL DEFAULT 'Acquaintance',updated_at TEXT NOT NULL,PRIMARY KEY(world_id,character_id,target_id));
  CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_posts_world ON posts(world_id,created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id,created_at);
  CREATE INDEX IF NOT EXISTS idx_stories_expiry ON stories(expires_at);
  CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id,created_at);
  CREATE INDEX IF NOT EXISTS idx_events_world ON social_events(world_id,created_at);
  CREATE INDEX IF NOT EXISTS idx_generation_owner ON generation_jobs(owner_id,created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id,created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_memories_character ON character_memories(character_id,world_id,created_at DESC);

  CREATE TABLE IF NOT EXISTS world_members (
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'member',
    status TEXT NOT NULL DEFAULT 'active',
    joined_at TEXT NOT NULL,
    PRIMARY KEY(world_id,user_id)
  );
  CREATE TABLE IF NOT EXISTS world_invites (
    id TEXT PRIMARY KEY,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    invited_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    invited_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    responded_at TEXT,
    UNIQUE(world_id,invited_user_id)
  );
  CREATE TABLE IF NOT EXISTS world_settings (
    world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
    settings_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS user_simulation_settings (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    settings_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS character_autonomy (
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    sociability REAL NOT NULL DEFAULT 50,
    initiative REAL NOT NULL DEFAULT 45,
    posting_frequency REAL NOT NULL DEFAULT 25,
    comment_frequency REAL NOT NULL DEFAULT 35,
    messaging_frequency REAL NOT NULL DEFAULT 30,
    group_participation REAL NOT NULL DEFAULT 45,
    preferred_topics_json TEXT NOT NULL DEFAULT '[]',
    quiet_start TEXT,
    quiet_end TEXT,
    last_proactive_at TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(world_id,character_id)
  );
  CREATE TABLE IF NOT EXISTS background_jobs (
    id TEXT PRIMARY KEY,
    job_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    dedupe_key TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'queued',
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5,
    available_at TEXT NOT NULL,
    locked_at TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS character_observations (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES social_events(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    attention_score REAL NOT NULL,
    action_taken TEXT NOT NULL DEFAULT 'ignore',
    created_at TEXT NOT NULL,
    UNIQUE(event_id,character_id)
  );
  CREATE TABLE IF NOT EXISTS social_event_deliveries (
    event_id TEXT NOT NULL REFERENCES social_events(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending',
    attention_score REAL NOT NULL DEFAULT 0,
    decision_json TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(event_id,character_id)
  );
  CREATE TABLE IF NOT EXISTS character_social_actions (
    id TEXT PRIMARY KEY,
    event_id TEXT REFERENCES social_events(id) ON DELETE SET NULL,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    action_type TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,
    content TEXT,
    idempotency_key TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS group_chat_settings (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    context TEXT NOT NULL DEFAULT '',
    autonomous INTEGER NOT NULL DEFAULT 1,
    pace TEXT NOT NULL DEFAULT 'balanced',
    max_messages_per_burst INTEGER NOT NULL DEFAULT 5,
    participation_mode TEXT NOT NULL DEFAULT 'participant',
    paused INTEGER NOT NULL DEFAULT 0,
    next_run_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS conversation_summaries (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    summary TEXT NOT NULL DEFAULT '',
    unresolved_json TEXT NOT NULL DEFAULT '[]',
    previous_topics_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS shared_content_references (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    content_type TEXT NOT NULL,
    content_id TEXT NOT NULL,
    world_id TEXT,
    visibility TEXT NOT NULL,
    created_by_type TEXT NOT NULL,
    created_by_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS story_views (
    story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    viewer_type TEXT NOT NULL,
    viewer_id TEXT NOT NULL,
    viewed_at TEXT NOT NULL,
    PRIMARY KEY(story_id,viewer_type,viewer_id)
  );
  CREATE TABLE IF NOT EXISTS story_reactions (
    story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    actor_type TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    reaction TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY(story_id,actor_type,actor_id)
  );
  CREATE TABLE IF NOT EXISTS activities (
    id TEXT PRIMARY KEY,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    created_by_type TEXT NOT NULL,
    created_by_id TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    location TEXT,
    starts_at TEXT,
    status TEXT NOT NULL DEFAULT 'proposed',
    outcome TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS activity_participants (
    activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
    actor_type TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    response TEXT NOT NULL DEFAULT 'invited',
    joined_at TEXT NOT NULL,
    PRIMARY KEY(activity_id,actor_type,actor_id)
  );
  CREATE TABLE IF NOT EXISTS user_progression (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    xp INTEGER NOT NULL DEFAULT 0,
    level INTEGER NOT NULL DEFAULT 1,
    reputation INTEGER NOT NULL DEFAULT 0,
    influence INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS character_progression (
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    xp INTEGER NOT NULL DEFAULT 0,
    level INTEGER NOT NULL DEFAULT 1,
    social_score INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(character_id,world_id)
  );
  CREATE TABLE IF NOT EXISTS experience_transactions (
    id TEXT PRIMARY KEY,
    actor_type TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    world_id TEXT,
    source_type TEXT NOT NULL,
    source_id TEXT NOT NULL,
    amount INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(actor_type,actor_id,source_type,source_id)
  );
  CREATE TABLE IF NOT EXISTS world_tick_records (
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    tick_key TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY(world_id,tick_key)
  );
  CREATE TABLE IF NOT EXISTS world_milestones (
    id TEXT PRIMARY KEY,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    milestone_key TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    achieved_at TEXT NOT NULL,
    UNIQUE(world_id,milestone_key)
  );
  CREATE TABLE IF NOT EXISTS fictional_investigations (
    id TEXT PRIMARY KEY,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    target_name TEXT NOT NULL,
    target_profile TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    suspicion INTEGER NOT NULL DEFAULT 0,
    access_level INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS investigation_clues (
    id TEXT PRIMARY KEY,
    investigation_id TEXT NOT NULL REFERENCES fictional_investigations(id) ON DELETE CASCADE,
    clue_key TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    hint TEXT NOT NULL DEFAULT '',
    unlock_level INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    UNIQUE(investigation_id,clue_key)
  );
  CREATE TABLE IF NOT EXISTS investigation_progress (
    investigation_id TEXT NOT NULL REFERENCES fictional_investigations(id) ON DELETE CASCADE,
    clue_id TEXT NOT NULL REFERENCES investigation_clues(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'locked',
    discovered_at TEXT,
    PRIMARY KEY(investigation_id,clue_id)
  );
  CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    asset_type TEXT NOT NULL,
    storage_key TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    attribution TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS model_task_routing (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    task TEXT NOT NULL,
    provider_config_id TEXT REFERENCES ai_provider_configs(id) ON DELETE SET NULL,
    model TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(user_id,task)
  );

  CREATE TABLE IF NOT EXISTS character_posts (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    visibility TEXT NOT NULL DEFAULT 'public',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS character_post_likes (
    post_id TEXT NOT NULL REFERENCES character_posts(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY(post_id,character_id)
  );
  CREATE TABLE IF NOT EXISTS character_story_items (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    background TEXT NOT NULL DEFAULT '#1877F2',
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS character_post_comments (
    id TEXT PRIMARY KEY,
    post_id TEXT NOT NULL REFERENCES character_posts(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES character_post_comments(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS character_comment_likes (
    comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY(comment_id,character_id)
  );
  CREATE TABLE IF NOT EXISTS group_chat_runs (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'queued',
    message_count INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    started_at TEXT,
    finished_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_character_posts_world ON character_posts(world_id,created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_character_stories_expiry ON character_story_items(expires_at);

  CREATE TABLE IF NOT EXISTS character_likes (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY(post_id,character_id)
  );
  CREATE TABLE IF NOT EXISTS character_follow_preferences (
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    target_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY(character_id,target_user_id,world_id)
  );
  CREATE TABLE IF NOT EXISTS user_world_sessions (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    world_id TEXT REFERENCES worlds(id) ON DELETE SET NULL,
    entered_at TEXT,
    last_saved_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS world_savepoints (
    id TEXT PRIMARY KEY,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    saved_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    snapshot_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS world_rumours (
    id TEXT PRIMARY KEY,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    target_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    claim TEXT NOT NULL,
    spreader_ids_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL,
    resolved_at TEXT
  );
  CREATE TABLE IF NOT EXISTS godfather_action_logs (
    id TEXT PRIMARY KEY,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    request_message_id TEXT NOT NULL,
    request_text TEXT NOT NULL,
    action_type TEXT NOT NULL,
    action_json TEXT NOT NULL,
    outcome TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS character_souls (
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(world_id,character_id)
  );
  CREATE TABLE IF NOT EXISTS character_moderation (
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'active',
    reason TEXT NOT NULL DEFAULT '',
    muted_by TEXT,
    muted_at TEXT,
    unmuted_at TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(world_id,character_id)
  );
  CREATE TABLE IF NOT EXISTS character_promotions (
    id TEXT PRIMARY KEY,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    reason TEXT NOT NULL,
    promoted_at TEXT NOT NULL,
    UNIQUE(world_id,character_id)
  );
  CREATE TABLE IF NOT EXISTS profile_views (
    target_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    world_id TEXT REFERENCES worlds(id) ON DELETE CASCADE,
    viewer_type TEXT NOT NULL CHECK(viewer_type IN ('user','character')),
    viewer_id TEXT NOT NULL,
    first_viewed_at TEXT NOT NULL,
    last_viewed_at TEXT NOT NULL,
    PRIMARY KEY(target_user_id,world_id,viewer_type,viewer_id)
  );
  CREATE TABLE IF NOT EXISTS post_views (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    viewer_type TEXT NOT NULL CHECK(viewer_type IN ('user','character')),
    viewer_id TEXT NOT NULL,
    viewed_at TEXT NOT NULL,
    PRIMARY KEY(post_id,viewer_type,viewer_id)
  );
  CREATE TABLE IF NOT EXISTS world_initial_snapshots (
    world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
    snapshot_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS world_event_state (
    world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
    next_event_at TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_event_id TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS world_random_events (
    id TEXT PRIMARY KEY,
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    entity_id TEXT,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS world_knowledge (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    normalized_term TEXT NOT NULL,
    term TEXT NOT NULL,
    summary TEXT NOT NULL,
    source_title TEXT NOT NULL,
    source_url TEXT NOT NULL,
    searched_at TEXT NOT NULL,
    PRIMARY KEY(user_id,normalized_term)
  );
  CREATE INDEX IF NOT EXISTS idx_profile_views_target ON profile_views(target_user_id,last_viewed_at DESC);
  CREATE INDEX IF NOT EXISTS idx_post_views_post ON post_views(post_id,viewed_at DESC);
  CREATE INDEX IF NOT EXISTS idx_world_random_events ON world_random_events(world_id,created_at DESC);

  CREATE INDEX IF NOT EXISTS idx_world_savepoints_world ON world_savepoints(world_id,created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_world_rumours_active ON world_rumours(world_id,status,created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_godfather_actions_world ON godfather_action_logs(world_id,created_at DESC);

  CREATE INDEX IF NOT EXISTS idx_background_jobs_due ON background_jobs(status,available_at,created_at);
  CREATE INDEX IF NOT EXISTS idx_social_deliveries_status ON social_event_deliveries(status,updated_at);
  CREATE INDEX IF NOT EXISTS idx_character_autonomy_enabled ON character_autonomy(world_id,enabled);
  CREATE INDEX IF NOT EXISTS idx_world_members_user ON world_members(user_id,status);
  CREATE INDEX IF NOT EXISTS idx_activities_world ON activities(world_id,created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_world_invites_user ON world_invites(invited_user_id,status);

`);
export const now = () => new Date().toISOString();
export const newId = () => randomUUID();

function ensureColumn(table: string, definition: string) {
  const column = definition.trim().split(/\s+/)[0];
  const existing = db.pragma("table_info(" + table + ")") as Array<{ name: string }>;
  if (!existing.some(item => item.name === column)) {
    db.exec("ALTER TABLE " + table + " ADD COLUMN " + definition);
  }
}
ensureColumn("character_memories", "memory_type TEXT NOT NULL DEFAULT 'social_interaction'");
ensureColumn("character_memories", "details TEXT NOT NULL DEFAULT ''");
ensureColumn("character_memories", "people_json TEXT NOT NULL DEFAULT '[]'");
ensureColumn("character_memories", "confidence REAL NOT NULL DEFAULT 0.8");
ensureColumn("character_memories", "privacy_scope TEXT NOT NULL DEFAULT 'world'");
ensureColumn("character_memories", "scope_id TEXT");
ensureColumn("character_memories", "last_referenced_at TEXT");
ensureColumn("social_events", "processing_status TEXT NOT NULL DEFAULT 'queued'");
ensureColumn("social_events", "processed_at TEXT");
ensureColumn("comments", "actor_type TEXT NOT NULL DEFAULT 'user'");
ensureColumn("comments", "actor_id TEXT");
ensureColumn("posts", "actor_type TEXT NOT NULL DEFAULT 'user'");
ensureColumn("posts", "actor_id TEXT");
ensureColumn("posts", "hacked INTEGER NOT NULL DEFAULT 0");
ensureColumn("posts", "media_url TEXT");
ensureColumn("posts", "image_prompt TEXT");
ensureColumn("posts", "media_kind TEXT");
ensureColumn("characters", "social_links_json TEXT NOT NULL DEFAULT '{}'");
ensureColumn("world_profiles", "age INTEGER");
ensureColumn("notifications", "world_id TEXT");


ensureColumn("investigation_clues", "solution TEXT NOT NULL DEFAULT ''");

ensureColumn("character_autonomy", "last_post_at TEXT");

// Preserve existing worlds by creating a default in-world identity for each owner.
db.prepare("INSERT OR IGNORE INTO world_profiles (world_id,user_id,username,display_name,bio,avatar_url,created_at,updated_at) SELECT w.id,w.owner_id,u.username,u.display_name,u.bio,u.avatar_url,w.created_at,w.updated_at FROM worlds w JOIN users u ON u.id=w.owner_id").run();
