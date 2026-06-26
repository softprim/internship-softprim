import jwt from "jsonwebtoken";
import { config } from "./config.js";

export interface AuthClaims {
  /** authenticated user id */
  userId: string;
}

interface TokenPayload {
  sub: string;
}

/**
 * Verify a connection token. Tokens are short-lived HMAC-signed JWTs minted by
 * the web app's `/api/token` route using the same shared secret. Returns the
 * claims or null if invalid/expired.
 */
export function verifyToken(token: string | undefined): AuthClaims | null {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, config.authSecret) as TokenPayload;
    if (!payload.sub) return null;
    return { userId: payload.sub };
  } catch {
    return null;
  }
}

/** Helper (also used in tests) to mint a token for a user. */
export function signToken(userId: string, expiresInSeconds = 3600): string {
  return jwt.sign({ sub: userId }, config.authSecret, {
    expiresIn: expiresInSeconds,
  });
}
