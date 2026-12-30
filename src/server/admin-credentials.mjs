import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const SESSION_MS = 12 * 60 * 60 * 1000;

export function hashAdminPassword(password, salt = randomBytes(16).toString("hex")) {
  if (typeof password !== "string" || password.length < 16 || password.length > 256) {
    throw new Error("Admin password must contain 16–256 characters");
  }
  return `scrypt:${salt}:${scryptSync(password, Buffer.from(salt, "hex"), 32).toString("hex")}`;
}

export function verifyAdminPassword(password, encoded) {
  if (typeof password !== "string" || password.length > 256) return false;
  const match = /^scrypt:([0-9a-f]{32}):([0-9a-f]{64})$/.exec(encoded || "");
  if (!match) return false;
  const received = scryptSync(password, Buffer.from(match[1], "hex"), 32);
  return timingSafeEqual(received, Buffer.from(match[2], "hex"));
}

function signingKey(config) {
  return `${config.adminPasswordHash || ""}:${config.secretKey || config.adminToken || ""}`;
}

function signature(payload, config) {
  return createHmac("sha256", signingKey(config)).update(payload).digest("base64url");
}

export function createAdminSession(username, config, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ username, expiresAt: now + SESSION_MS })).toString("base64url");
  return `${payload}.${signature(payload, config)}`;
}

export function verifyAdminSession(session, config, now = Date.now()) {
  if (!config.adminUsername || !config.adminPasswordHash || typeof session !== "string" || session.length > 1024) return null;
  const [payload, supplied, extra] = session.split(".");
  if (!payload || !supplied || extra) return null;
  const expected = signature(payload, config);
  const receivedBuffer = Buffer.from(supplied);
  const expectedBuffer = Buffer.from(expected);
  if (receivedBuffer.length !== expectedBuffer.length || !timingSafeEqual(receivedBuffer, expectedBuffer)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data.username === config.adminUsername && Number.isFinite(data.expiresAt) &&
      data.expiresAt > now && data.expiresAt <= now + SESSION_MS ? data.username : null;
  } catch { return null; }
}
