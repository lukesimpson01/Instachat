import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const directory = await mkdtemp(join(tmpdir(), "instachat-dev-smoke-"));
const baseUrl = "http://127.0.0.1:5173";
const env = {
  ...process.env,
  NODE_ENV: "development",
  PORT: "3001",
  SQLITE_PATH: join(directory, "dev-smoke.sqlite"),
  UPLOAD_DIR: join(directory, "uploads"),
  DEEPSEEK_API_KEY: ""
};
delete env.PROVIDER_ENCRYPTION_KEY;

const dev = spawn("npm", ["run", "dev"], {
  cwd: process.cwd(),
  env,
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"]
});
let output = "";
dev.stdout.on("data", chunk => { output += String(chunk); });
dev.stderr.on("data", chunk => { output += String(chunk); });

async function waitForDev() {
  let lastError = "development servers did not become ready";
  for (let attempt = 0; attempt < 70; attempt += 1) {
    if (dev.exitCode !== null) throw new Error("npm run dev exited early:\n" + output);
    try {
      const [page, health] = await Promise.all([
        fetch(baseUrl + "/"),
        fetch(baseUrl + "/api/health")
      ]);
      const html = await page.text();
      const api = await health.json();
      if (page.ok && html.includes("/@vite/client") && health.ok && api.ok === true) return;
      lastError = "web page or API health check returned an unexpected response";
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(250);
  }
  throw new Error("npm run dev did not become ready: " + lastError + "\n" + output);
}

try {
  await waitForDev();
  const localProfileResponse = await fetch(baseUrl + "/api/auth/me");
  if (!localProfileResponse.ok) throw new Error("InstaChat should create a local profile automatically without a login screen.");
  const localProfile = await localProfileResponse.json();
  if (!localProfile.user?.id || !localProfile.user?.username) throw new Error("The automatic local profile response is incomplete.");
  const moduleResponse = await fetch(baseUrl + "/src/main.tsx");
  if (!moduleResponse.ok) throw new Error("Vite could not serve the React entry module.");
  const moduleText = await moduleResponse.text();
  if (!moduleText.includes("App")) throw new Error("The React app entry module did not transform.");
  process.stdout.write("InstaChat development smoke test passed: npm run dev started Vite and Express, the web page loaded, Vite transformed the app entry, and /api/health worked through the proxy.\n");
} catch (error) {
  process.stderr.write((error instanceof Error ? error.stack : String(error)) + "\n" + output);
  process.exitCode = 1;
} finally {
  if (dev.pid) {
    try {
      if (process.platform !== "win32") process.kill(-dev.pid, "SIGTERM");
      else dev.kill("SIGTERM");
    } catch { dev.kill("SIGTERM"); }
  }
  await Promise.race([
    new Promise(resolve => dev.once("exit", resolve)),
    delay(2500)
  ]);
  if (dev.exitCode === null && dev.pid) {
    try {
      if (process.platform !== "win32") process.kill(-dev.pid, "SIGKILL");
      else dev.kill("SIGKILL");
    } catch { dev.kill("SIGKILL"); }
  }
  await rm(directory, { recursive: true, force: true });
}
