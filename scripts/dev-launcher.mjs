import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { copyFile, existsSync, readFile, writeFile } from "node:fs";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const tsxCli = join(root, "node_modules", "tsx", "dist", "cli.mjs");
const viteCli = join(root, "node_modules", "vite", "bin", "vite.js");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const children = new Set();
let stopping = false;

function log(message) {
  process.stdout.write("\n[InstaChat] " + message + "\n");
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    ...options
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(command + " " + args.join(" ") + " failed with exit code " + result.status);
}

function startNode(args, env) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: "inherit",
    windowsHide: false
  });
  children.add(child);
  child.once("exit", () => children.delete(child));
  child.once("error", error => log("A development process reported an error: " + error.message));
  return child;
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  child.kill("SIGTERM");
  await Promise.race([
    new Promise(resolve => child.once("exit", resolve)),
    delay(1800)
  ]);
  if (child.exitCode === null) child.kill("SIGKILL");
}

async function shutdown(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  log("Stopping InstaChat development servers...");
  await Promise.all([...children].map(stopChild));
  process.exit(exitCode);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not allocate a local port.")));
        return;
      }
      const port = address.port;
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

async function waitForReady(child, url, check, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "waiting for the service to respond";
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(label + " exited before becoming ready.");
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1800) });
      if (await check(response)) return;
      lastError = "received HTTP " + response.status + " from " + url;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(250);
  }
  throw new Error(label + " did not become ready: " + lastError);
}

async function prepareEnvironment() {
  const envPath = join(root, ".env");
  if (!existsSync(envPath)) {
    const examplePath = join(root, ".env.example");
    if (!existsSync(examplePath)) throw new Error("The .env.example file is missing.");
    await promisify(copyFile)(examplePath, envPath);
    log("Created .env from .env.example.");
  }

  let contents = await promisify(readFile)(envPath, "utf8");
  const keyLine = contents.match(/^PROVIDER_ENCRYPTION_KEY=(.*)$/m);
  if (!keyLine || !keyLine[1].trim()) {
    const key = randomBytes(32).toString("hex");
    if (keyLine) contents = contents.replace(/^PROVIDER_ENCRYPTION_KEY=.*$/m, "PROVIDER_ENCRYPTION_KEY=" + key);
    else contents += "\nPROVIDER_ENCRYPTION_KEY=" + key + "\n";
    await promisify(writeFile)(envPath, contents, "utf8");
    log("Generated a local encryption key in .env. Keep this file private and backed up.");
  }
}

function openBrowser(url) {
  let command;
  let args;
  if (process.platform === "darwin") {
    command = "open";
    args = [url];
  } else if (process.platform === "win32") {
    command = "cmd";
    args = ["/c", "start", "", url];
  } else {
    command = "xdg-open";
    args = [url];
  }
  const browser = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
  browser.once("error", error => log("Could not open the browser automatically: " + error.message));
  browser.unref();
}

async function startApi() {
  for (let attempt = 1; attempt <= 15; attempt += 1) {
    const port = await freePort();
    log("Starting the API on port " + port + (attempt > 1 ? " (retry " + attempt + "/15)" : "") + "...");
    const child = startNode([tsxCli, "watch", "server/index.ts"], { NODE_ENV: "development", PORT: String(port) });
    try {
      await waitForReady(child, "http://127.0.0.1:" + port + "/api/health", async response => {
        if (!response.ok) return false;
        const health = await response.json();
        return health.ok === true;
      }, "API server");
      return { child, port };
    } catch (error) {
      await stopChild(child);
      if (attempt === 15) throw error;
      log("That API port could not be used; selecting another one.");
    }
  }
  throw new Error("Could not find an available API port.");
}

async function startWeb(apiPort) {
  for (let attempt = 1; attempt <= 15; attempt += 1) {
    const port = await freePort();
    log("Starting the web app on port " + port + (attempt > 1 ? " (retry " + attempt + "/15)" : "") + "...");
    const child = startNode([viteCli, "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
      NODE_ENV: "development",
      API_PORT: String(apiPort)
    });
    try {
      await waitForReady(child, "http://127.0.0.1:" + port + "/", async response => {
        if (!response.ok) return false;
        const html = await response.text();
        return html.includes("/@vite/client");
      }, "Vite web server");
      return { child, port };
    } catch (error) {
      await stopChild(child);
      if (attempt === 15) throw error;
      log("That web port could not be used; selecting another one.");
    }
  }
  throw new Error("Could not find an available web port.");
}

async function main() {
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 24) {
    throw new Error("InstaChat requires Node.js 24 or newer. Install the current Node.js LTS release, then double-click this launcher again.");
  }

  log("Preparing your local development environment...");
  if (!existsSync(tsxCli) || !existsSync(viteCli)) {
    log("Installing project dependencies. This only happens when they are missing...");
    run(process.platform === "win32" ? "npm.cmd" : "npm", ["install"], { shell: process.platform === "win32" });
  }
  await prepareEnvironment();

  log("Preparing the local database...");
  run(process.execPath, [tsxCli, "server/init-db.ts"], {
    env: { ...process.env, NODE_ENV: "development" }
  });

  const api = await startApi();
  const web = await startWeb(api.port);
  const url = "http://127.0.0.1:" + web.port;

  log("InstaChat is ready.");
  log("Website: " + url);
  log("API: http://127.0.0.1:" + api.port);
  log("This window must stay open while you use InstaChat. Press Ctrl+C to stop both servers.");
  openBrowser(url);
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));
process.on("uncaughtException", error => {
  log("Startup failed: " + error.message);
  void shutdown(1);
});
process.on("unhandledRejection", error => {
  log("Startup failed: " + (error instanceof Error ? error.message : String(error)));
  void shutdown(1);
});

main().catch(error => {
  log("Could not start InstaChat: " + (error instanceof Error ? error.message : String(error)));
  log("Check that Node.js 24+ is installed and that this folder contains package.json.");
  void shutdown(1);
});
