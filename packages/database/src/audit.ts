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
  "token",
  "accesstoken",
  "refreshtoken",
  "secret",
  "apikey",
  "authorization",
]);

function sanitizeMetadata(data?: Record<string, unknown> | null): Record<string, unknown> | undefined {
  if (!data) return undefined;
  const sanitized: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(data)) {
    if (REDACTED_KEYS.has(key.toLowerCase())) {
      sanitized[key] = "[REDACTED]";
    } else if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      sanitized[key] = sanitizeMetadata(value as Record<string, unknown>);
    } else {
      sanitized[key] = value;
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
