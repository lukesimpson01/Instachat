import "dotenv/config";
import express from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { router } from "./routes.js";
import { resumePendingGenerations } from "./generation.js";
import { extendedRouter } from "./extended-routes.js";
import { startWorkers } from "./worker.js";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", process.env.NODE_ENV === "production" ? 1 : false);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "https:"], connectSrc: ["'self'"], fontSrc: ["'self'", "data:"],
      objectSrc: ["'none'"], frameAncestors: ["'none'"]
    }
  }
}));
app.use(express.json({ limit: "1mb" }));
app.use("/api/auth", rateLimit({
  windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: "draft-8",
  legacyHeaders: false, message: { error: "Too many sign-in attempts. Please try again later." }
}));
app.use("/api", router);
app.use("/api", extendedRouter);
app.use("/uploads", express.static(resolve(process.env.UPLOAD_DIR ?? "./uploads"), { index: false, maxAge: process.env.NODE_ENV === "production" ? "7d" : 0 }));
const distPath = resolve("dist");
if (existsSync(distPath)) {
  app.use(express.static(distPath, { index: false, maxAge: process.env.NODE_ENV === "production" ? "1h" : 0 }));
  app.get("/{*path}", (_req, res) => res.sendFile(resolve(distPath, "index.html")));
}
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const message = error instanceof Error ? error.message : "Unexpected server error.";
  if (process.env.NODE_ENV !== "production") console.error("[instachat]", message);
  res.status(500).json({ error: "The request could not be completed." });
});
const port = Number(process.env.PORT) || 3001;
app.listen(port, () => {
  console.log("InstaChat API listening on port " + port);
  resumePendingGenerations();
  startWorkers();
});
