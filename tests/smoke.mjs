import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

const directory = await mkdtemp(join(tmpdir(), "instachat-smoke-"));
const portProbe = createServer();
await new Promise((resolve, reject) => {
  portProbe.once("error", reject);
  portProbe.listen(0, "127.0.0.1", resolve);
});
const address = portProbe.address();
if (!address || typeof address === "string") throw new Error("Could not reserve a local port.");
const port = address.port;
await new Promise(resolve => portProbe.close(resolve));

const baseUrl = "http://127.0.0.1:" + port;
const env = {
  ...process.env,
  NODE_ENV: "production",
  PORT: String(port),
  SQLITE_PATH: join(directory, "smoke.sqlite"),
  DEEPSEEK_API_KEY: ""
};
delete env.PROVIDER_ENCRYPTION_KEY;

const server = spawn(process.execPath, ["dist-server/server/index.js"], {
  cwd: process.cwd(),
  env,
  stdio: ["ignore", "pipe", "pipe"]
});
let serverOutput = "";
server.stdout.on("data", chunk => { serverOutput += String(chunk); });
server.stderr.on("data", chunk => { serverOutput += String(chunk); });

let cookie = "";
async function call(path, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  if (cookie) headers.Cookie = cookie;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(baseUrl + path, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  const raw = await response.text();
  let data = {};
  if (raw) {
    try { data = JSON.parse(raw); }
    catch { throw new Error("Expected JSON from " + path + ", got: " + raw.slice(0, 240)); }
  }
  if (!response.ok) {
    throw new Error((options.method ?? "GET") + " " + path + " returned " + response.status + ": " + (data.error ?? raw));
  }
  return data;
}

async function waitForServer() {
  let lastError = "server did not become ready";
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (server.exitCode !== null) throw new Error("Server exited early: " + serverOutput);
    try {
      const response = await fetch(baseUrl + "/api/health");
      if (response.ok) return;
      lastError = "health endpoint returned " + response.status;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(200);
  }
  throw new Error("Server startup timed out: " + lastError + "\n" + serverOutput);
}

try {
  await waitForServer();
  const htmlResponse = await fetch(baseUrl + "/");
  const html = await htmlResponse.text();
  if (!htmlResponse.ok || !html.includes("InstaChat")) throw new Error("Production frontend was not served.");

  const username = "ci_" + String(process.pid);
  const registration = await fetch(baseUrl + "/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, displayName: "CI Smoke User", password: "a-long-password-123" })
  });
  if (registration.status !== 201) throw new Error("Registration failed: " + await registration.text());
  const setCookie = registration.headers.getSetCookie?.()[0] ?? registration.headers.get("set-cookie");
  if (!setCookie) throw new Error("Registration did not issue a session cookie.");
  cookie = setCookie.split(";")[0];

  const me = await call("/api/auth/me");
  if (me.user?.username !== username) throw new Error("Authenticated session did not resolve to the new user.");

  const post = await call("/api/posts", {
    method: "POST",
    body: { content: "InstaChat production smoke test post." }
  });
  const feed = await call("/api/feed");
  if (!feed.posts?.some(item => item.id === post.id)) throw new Error("Published post was not returned by the feed.");

  const like = await call("/api/posts/" + post.id + "/like", { method: "POST", body: {} });
  if (like.liked !== true || like.likeCount !== 1) throw new Error("Post like did not persist.");

  await call("/api/posts/" + post.id + "/comments", {
    method: "POST",
    body: { content: "Smoke test comment." }
  });
  const comments = await call("/api/posts/" + post.id + "/comments");
  if (comments.comments?.length !== 1) throw new Error("Comment did not persist.");

  await call("/api/stories", {
    method: "POST",
    body: { content: "Smoke test story.", background: "#1877F2", audience: "public" }
  });
  const stories = await call("/api/stories");
  if (!stories.stories?.length) throw new Error("Story did not persist.");

  const world = await call("/api/worlds", {
    method: "POST",
    body: {
      name: "CI Test World",
      description: "A small world used to verify persisted generation jobs.",
      setting: "CI environment",
      genre: "Smoke test",
      timePeriod: "Present day"
    }
  });
  if (!world.worldId || !world.generation?.id) throw new Error("World creation did not persist a generation job.");

  let generation = null;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const result = await call("/api/generation/" + world.generation.id);
    generation = result.job;
    if (generation.status === "blocked" || generation.status === "failed" || generation.status === "completed") break;
    await delay(150);
  }
  if (generation?.status !== "blocked") {
    throw new Error("Without an AI key, world generation should stop in the explicit blocked state; received " + generation?.status);
  }
  const latest = await call("/api/generation/latest");
  if (latest.job?.id !== world.generation.id) throw new Error("Latest generation job could not be resumed.");

  const clockBefore = await call("/api/worlds/" + world.worldId + "/clock");
  await call("/api/worlds/" + world.worldId + "/clock/advance", { method: "POST", body: {} });
  const clockAfter = await call("/api/worlds/" + world.worldId + "/clock");
  const beforeTime = new Date(clockBefore.clock.currentDate + "T" + clockBefore.clock.currentTime + ":00.000Z");
  const afterTime = new Date(clockAfter.clock.currentDate + "T" + clockAfter.clock.currentTime + ":00.000Z");
  if (afterTime.getTime() - beforeTime.getTime() !== 60 * 60 * 1000) {
    throw new Error("World clock did not persist exactly one simulated hour.");
  }
  const worldDetail = await call("/api/worlds/" + world.worldId);
  if (!worldDetail.world?.name) throw new Error("Persisted world could not be loaded.");

  const profile = await call("/api/profile", {
    method: "PATCH",
    body: { displayName: "Updated CI User", bio: "Profile smoke test.", avatarUrl: null }
  });
  if (profile.user?.display_name !== "Updated CI User") throw new Error("Profile update did not persist.");

  await call("/api/auth/logout", { method: "POST", body: {} });
  cookie = "";
  const signedOut = await fetch(baseUrl + "/api/auth/me");
  if (signedOut.status !== 401) throw new Error("Logout did not invalidate the session.");

  process.stdout.write("InstaChat runtime smoke test passed: frontend, auth, post/feed/like/comment, story, world persistence, blocked generation and logout.\n");
} catch (error) {
  process.stderr.write((error instanceof Error ? error.stack : String(error)) + "\n" + serverOutput);
  process.exitCode = 1;
} finally {
  server.kill("SIGTERM");
  await Promise.race([
    new Promise(resolve => server.once("exit", resolve)),
    delay(2000)
  ]);
  if (server.exitCode === null) server.kill("SIGKILL");
  await rm(directory, { recursive: true, force: true });
}
