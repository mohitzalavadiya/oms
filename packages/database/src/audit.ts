import { prisma } from "./client";

export interface LogAuditEventParams {
  workspaceId?: string | null;
  actorId?: string | null;
  action: string;
  resource: string;
  resourceId?: string | null;
  metadata?: Record<string, unknown> | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  prismaClient?: {
    auditLog: {
      create: typeof prisma.auditLog.create;
    };
  };
}

const REDACTED_KEYS = new Set([
  "password",
  "confirmpassword",
  "newpassword",
  "currentpassword",
  "oldpassword",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "sessiontoken",
  "secret",
  "apikey",
  "authorization",
  "clientsecret",
  "webhooksecret",
  "privatekey",
  "passcode",
  "otp",
  "cookie",
  "setcookie",
  "encryptedpayload",
  "encryptionkey",
  "masterkey",
  "credentialencryptionkeys",
  "ciphertext",
  "ct",
  "iv",
  "authtag",
  "tag",
  "edek",
  "lwarefreshtoken",
  "appsecret",
]);

function normalizeKeyForRedaction(key: string): string {
  return key.toLowerCase().replace(/[-_]/g, "");
}

function sanitizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item));
  }
  if (typeof value === "object" && value !== null) {
    return sanitizeMetadata(value as Record<string, unknown>);
  }
  return value;
}

function sanitizeMetadata(data?: Record<string, unknown> | null): Record<string, unknown> | undefined {
  if (!data) return undefined;
  const sanitized: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(data)) {
    if (REDACTED_KEYS.has(normalizeKeyForRedaction(key))) {
      sanitized[key] = "[REDACTED]";
    } else {
      sanitized[key] = sanitizeValue(value);
    }
  }

  return sanitized;
}

export async function logAuditEvent(params: LogAuditEventParams) {
  try {
    const sanitizedMetadata = sanitizeMetadata(params.metadata);
    const client = params.prismaClient || prisma;

    return await client.auditLog.create({
      data: {
        workspaceId: params.workspaceId ?? null,
        actorId: params.actorId ?? null,
        action: params.action,
        resource: params.resource,
        resourceId: params.resourceId ?? null,
        metadata: sanitizedMetadata as object,
        ipAddress: params.ipAddress ?? null,
        userAgent: params.userAgent ?? null,
      },
    });
  } catch (err) {
    // Audit logging failure should not crash the primary operational request
    console.error("[AuditLog Failure]", err);
    return null;
  }
}
