import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const digest = (value: string) => createHash("sha256").update(value).digest();
const signature = (value: string, secret: string) => createHmac("sha256", digest(`oauth-session:${secret}`)).update(value).digest("base64url");
export function createSetupSession(input: string, secret: string, now: Date): { cookie: string; sessionHash: string } {
  if (secret.length < 32 || !timingSafeEqual(digest(input), digest(secret))) throw new Error("OAUTH_SETUP_DENIED");
  const id = randomBytes(32).toString("base64url");
  const payload = `${id}.${now.getTime()}`;
  return { cookie: `payroll_setup=${payload}.${signature(payload, secret)}; HttpOnly; Secure; SameSite=Lax; Max-Age=600; Path=/oauth`, sessionHash: digest(id).toString("hex") };
}
export function verifySetupCookie(cookie: string, secret: string, now: Date): string {
  const values = cookie.split(";").map(s => s.trim()).filter(s => s.startsWith("payroll_setup="));
  if (values.length !== 1 || secret.length < 32) throw new Error("OAUTH_SESSION_INVALID");
  const value = values[0]!.slice("payroll_setup=".length);
  const match = /^([A-Za-z0-9_-]{43})\.(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!match) throw new Error("OAUTH_SESSION_INVALID");
  const [, id, timestamp, mac] = match;
  const age = now.getTime() - Number(timestamp);
  if (age < 0 || age >= 600_000 || !timingSafeEqual(digest(mac!), digest(signature(`${id}.${timestamp}`, secret)))) throw new Error("OAUTH_SESSION_INVALID");
  return digest(id!).toString("hex");
}
