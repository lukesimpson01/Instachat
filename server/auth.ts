import { createHash, randomBytes } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { db, newId, now } from "./db.js";

declare global {
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

const COOKIE_NAME = "instachat_session";
const SESSION_DAYS = 30;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function getCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie ?? "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

export function setSessionCookie(res: Response, token: string): void {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", COOKIE_NAME + "=" + encodeURIComponent(token) +
    "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + String(SESSION_DAYS * 86400) + secure);
}

export function clearSessionCookie(res: Response): void {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", COOKIE_NAME + "=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0" + secure);
}

export function createSession(userId: string, res: Response): void {
  const token = randomBytes(32).toString("base64url");
  const stamp = now();
  const expiry = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
  db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)")
    .run(hashToken(token), userId, expiry, stamp);
  setSessionCookie(res, token);
}

function localOwnerId(): string {
  const existing = db.prepare("SELECT id FROM users ORDER BY created_at ASC LIMIT 1").get() as { id: string } | undefined;
  if (existing) return existing.id;
  const id = newId();
  const stamp = now();
  const username = "local_" + randomBytes(6).toString("hex");
  db.prepare("INSERT INTO users (id,username,display_name,bio,password_hash,created_at,updated_at) VALUES(?,?,?,'',?,?,?)")
    .run(id, username, "You", randomBytes(32).toString("hex"), stamp, stamp);
  return id;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = getCookie(req, COOKIE_NAME);
  if (token) {
    const session = db.prepare("SELECT user_id, expires_at FROM sessions WHERE token_hash = ?")
      .get(hashToken(token)) as { user_id: string; expires_at: string } | undefined;
    if (session && session.expires_at > now()) {
      req.userId = session.user_id;
      next();
      return;
    }
    if (session) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
    clearSessionCookie(res);
  }

  // Local-first single-player mode: silently restore this installation's owner session.
  const userId = localOwnerId();
  createSession(userId, res);
  req.userId = userId;
  next();
}

export function userFromRequest(userId: string) {
  return db.prepare("SELECT id, username, display_name, bio, avatar_url, created_at FROM users WHERE id = ?")
    .get(userId) as { id: string; username: string; display_name: string; bio: string; avatar_url: string | null; created_at: string } | undefined;
}

export function logout(req: Request): void {
  const token = getCookie(req, COOKIE_NAME);
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
}

export const authenticatedId = (req: Request): string => {
  if (!req.userId) throw new Error("Authentication middleware was not applied");
  return req.userId;
};

export const createUserId = newId;
