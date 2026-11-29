import "server-only";
import crypto from "node:crypto";
import { promisify } from "node:util";
import { cookies } from "next/headers";
import { getDb } from "@/db";
import { profiles, sessions, users } from "@/db/schema";

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, opts: crypto.ScryptOptions) => Promise<Buffer>;
export const SESSION_COOKIE = "fs_session";
const SESSION_DAYS = 30;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(pw: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, 64, SCRYPT);
  return `scrypt$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, s, k] = stored.split("$");
  if (alg !== "scrypt" || !s || !k) return false;
  const key = await scrypt(pw, Buffer.from(s, "base64"), 64, SCRYPT);
  const expected = Buffer.from(k, "base64");
  return key.length === expected.length && crypto.timingSafeEqual(key, expected);
}

const tokenHash = (t: string) => crypto.createHash("sha256").update(t).digest("hex");
/** Same scrypt cost as a real hash, so a missing account does not answer faster than a wrong password. */
const DUMMY_HASH = `scrypt$${Buffer.alloc(16, 7).toString("base64")}$${Buffer.alloc(64, 9).toString("base64")}`;

export async function createSession(userId: string) {
  const db = await getDb();
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  await db.insert(sessions, { id: tokenHash(token), userId, expiresAt });
  // Expired sessions of this learner are cleared as new ones are made.
  const now = Date.now();
  for (const s of await db.find(sessions, { userId })) if (s.expiresAt.getTime() < now) await db.remove(sessions, s.id);
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" && process.env.INSECURE_COOKIES !== "true", path: "/", expires: expiresAt });
}

export async function destroySession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) {
    const db = await getDb();
    await db.remove(sessions, tokenHash(token));
  }
  jar.delete(SESSION_COOKIE);
}

export type CurrentUser = { id: string; email: string; isGuest: boolean };

export async function getCurrentUser(): Promise<CurrentUser | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const db = await getDb();
  const s = await db.get(sessions, tokenHash(token));
  if (!s || s.expiresAt.getTime() <= Date.now()) return null;
  const u = await db.get(users, s.userId);
  return u ? { id: u.id, email: u.email, isGuest: u.isGuest } : null;
}

export class AuthError extends Error { status = 401; }

/** Every data access in route handlers goes through this, so records are always scoped to the signed-in learner. */
export async function requireUser(): Promise<CurrentUser> {
  const u = await getCurrentUser();
  if (!u) throw new AuthError("Not signed in");
  return u;
}

export function validateEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

export async function signUp(email: string, password: string, isGuest = false) {
  const db = await getDb();
  const e = email.trim().toLowerCase();
  if (!validateEmail(e)) return { error: "Please enter a valid email address." } as const;
  if (password.length < 8) return { error: "Use at least 8 characters for your password." } as const;
  if (await db.findOne(users, { email: e })) return { error: "An account with this email already exists. Try signing in." } as const;
  const u = await db.insert(users, { email: e, passwordHash: await hashPassword(password), isGuest });
  await createSession(u.id);
  return { userId: u.id } as const;
}

export async function signIn(email: string, password: string) {
  const db = await getDb();
  const e = email.trim().toLowerCase();
  const u = await db.findOne(users, { email: e });
  if (!u) {
    await verifyPassword(password, DUMMY_HASH);
    return { error: "Email or password is incorrect." } as const;
  }
  if (!(await verifyPassword(password, u.passwordHash))) return { error: "Email or password is incorrect." } as const;
  await createSession(u.id);
  return { userId: u.id } as const;
}

export async function getProfile(userId: string) {
  const db = await getDb();
  return db.get(profiles, userId);
}
