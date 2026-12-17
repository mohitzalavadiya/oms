/**
 * OMS 7-Day Inactivity Session Timeout Verification
 *
 * Implements server-verified inactivity tracking:
 * - 7 days of inactivity results in session rejection.
 * - Timestamp is cryptographically signed with HMAC-SHA256 bound to userId.
 * - Browser JavaScript cannot tamper with or spoof the timestamp (httpOnly: true).
 * - Updates are throttled (only refreshed after 15 minutes of activity)
 *   to avoid cookie/header churn and prevent unnecessary database writes.
 */

export const INACTIVITY_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000; // 7 days in milliseconds
export const REFRESH_THROTTLE_MS = 15 * 60 * 1000; // 15 minutes throttle
export const INACTIVITY_COOKIE_NAME = "oms_last_active";
export const MIN_INACTIVITY_SECRET_LENGTH = 32; // Minimum 32 characters (256-bit entropy)

/**
 * Retrieves the dedicated session inactivity signing secret.
 * Strictly requires SESSION_INACTIVITY_SECRET with a minimum length of 32 characters.
 * Does NOT fall back to SUPABASE_SERVICE_ROLE_KEY or any hardcoded default value.
 * Returns null if missing or insufficient to guarantee fail-secure operation.
 */
export function getInactivitySigningSecret(): string | null {
  const secret = process.env.SESSION_INACTIVITY_SECRET;
  if (!secret || typeof secret !== "string") {
    return null;
  }
  const trimmed = secret.trim();
  if (trimmed.length < MIN_INACTIVITY_SECRET_LENGTH) {
    return null;
  }
  return trimmed;
}

/**
 * Computes HMAC-SHA256 signature using standard Web Crypto API (universal across Edge & Node.js).
 */
export async function computeHmacSha256(message: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signatureBuffer = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(signatureBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Creates a cryptographically signed cookie value for a user session.
 * Format: `<timestampMs>.<userId>.<hmacHex>`
 * Fails securely by throwing an Error if SESSION_INACTIVITY_SECRET is missing or invalid.
 */
export async function createSignedInactivityStamp(
  userId: string,
  timestampMs: number = Date.now(),
  customSecret?: string
): Promise<string> {
  const secret = customSecret || getInactivitySigningSecret();
  if (!secret) {
    throw new Error(
      "SESSION_INACTIVITY_SECRET is missing or does not meet the minimum 32-character requirement. Inactivity stamps cannot be minted."
    );
  }
  const payload = `${timestampMs}:${userId}`;
  const signature = await computeHmacSha256(payload, secret);
  return `${timestampMs}.${userId}.${signature}`;
}

export interface InactivityVerificationResult {
  valid: boolean;
  timestamp: number;
  expired: boolean;
  needsRefresh: boolean;
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Verifies a signed inactivity cookie value against the authenticated user ID.
 * If the cookie is absent, evaluates fallbackTimestampMs (e.g. user.last_sign_in_at)
 * as a conservative fallback without granting an unearned new 7-day window.
 * Fails securely if the secret is missing, invalid, or mismatched.
 */
export async function verifyInactivityStamp(
  cookieValue: string | undefined | null,
  expectedUserId: string,
  fallbackTimestampMs?: number,
  customSecret?: string
): Promise<InactivityVerificationResult> {
  const secret = customSecret || getInactivitySigningSecret();
  // Fail securely: if secret is missing or invalid, signatures cannot be verified
  if (!secret) {
    return { valid: false, timestamp: 0, expired: true, needsRefresh: false };
  }

  const now = Date.now();

  // If cookie is missing, evaluate fallback timestamp (e.g. auth user's last_sign_in_at)
  if (!cookieValue) {
    if (fallbackTimestampMs && !isNaN(fallbackTimestampMs)) {
      const fallbackElapsed = now - fallbackTimestampMs;
      if (fallbackElapsed > INACTIVITY_TIMEOUT_MS) {
        // Last sign-in was more than 7 days ago: reject as expired
        return { valid: false, timestamp: fallbackTimestampMs, expired: true, needsRefresh: false };
      }
      // Conservative fallback: valid based on last_sign_in_at
      return {
        valid: true,
        timestamp: fallbackTimestampMs,
        expired: false,
        needsRefresh: fallbackElapsed > REFRESH_THROTTLE_MS,
      };
    }
    // No cookie and no valid fallback timestamp: reject!
    return { valid: false, timestamp: 0, expired: true, needsRefresh: false };
  }

  const parts = cookieValue.split(".");
  if (parts.length !== 3) {
    return { valid: false, timestamp: 0, expired: true, needsRefresh: false };
  }

  const [timestampStr, cookieUserId, signature] = parts;
  const timestamp = parseInt(timestampStr, 10);

  if (isNaN(timestamp) || cookieUserId !== expectedUserId) {
    return { valid: false, timestamp: 0, expired: true, needsRefresh: false };
  }

  const payload = `${timestampStr}:${cookieUserId}`;
  const expectedSignature = await computeHmacSha256(payload, secret);

  if (!constantTimeEqualHex(signature, expectedSignature)) {
    // Signature mismatch: forged, modified, or signed with rotated/previous secret
    return { valid: false, timestamp: 0, expired: true, needsRefresh: false };
  }

  const elapsed = now - timestamp;
  const expired = elapsed > INACTIVITY_TIMEOUT_MS;
  const valid = !expired;
  const needsRefresh = !expired && elapsed > REFRESH_THROTTLE_MS;

  return {
    valid,
    timestamp,
    expired,
    needsRefresh,
  };
}

/**
 * Standard cookie configuration for the inactivity timestamp.
 */
export const INACTIVITY_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: 7 * 24 * 60 * 60, // 7 days in seconds
};

export const MFA_ONBOARDING_COOKIE_NAME = "oms_mfa_onboarding";
export const MFA_ONBOARDING_TTL_MS = 15 * 60 * 1000; // 15 minutes (matches AAL1 window)

export const MFA_ONBOARDING_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: 15 * 60, // 15 minutes in seconds
};

/**
 * Mints a server-signed HttpOnly cookie authorizing first-time Business Owner
 * TOTP enrollment immediately after signup email OTP verification.
 */
export async function createSignedMfaOnboardingCookie(userId: string): Promise<string> {
  const secret = getInactivitySigningSecret();
  if (!secret) {
    throw new Error("CRITICAL: SESSION_INACTIVITY_SECRET must be configured with at least 32 characters.");
  }
  const timestamp = Date.now().toString();
  const payload = `mfa_onboarding:${timestamp}:${userId}`;
  const signature = await computeHmacSha256(payload, secret);
  return `${timestamp}.${userId}.${signature}`;
}

/**
 * Verifies the server-signed MFA onboarding cookie for the exact authenticated user.
 */
export async function verifyMfaOnboardingCookie(
  cookieValue: string | undefined,
  expectedUserId: string
): Promise<boolean> {
  const secret = getInactivitySigningSecret();
  if (!secret || !cookieValue) {
    return false;
  }
  const parts = cookieValue.split(".");
  if (parts.length !== 3) {
    return false;
  }
  const [timestampStr, cookieUserId, signature] = parts;
  const timestamp = parseInt(timestampStr, 10);
  if (isNaN(timestamp) || cookieUserId !== expectedUserId) {
    return false;
  }
  const elapsed = Date.now() - timestamp;
  if (elapsed < 0 || elapsed > MFA_ONBOARDING_TTL_MS) {
    return false;
  }
  const payload = `mfa_onboarding:${timestampStr}:${cookieUserId}`;
  const expectedSignature = await computeHmacSha256(payload, secret);
  return constantTimeEqualHex(signature, expectedSignature);
}
