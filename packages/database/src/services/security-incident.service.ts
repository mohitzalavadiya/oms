import { prisma } from "../client";
import {
  assertPlatformAdminContext,
  type PlatformAdminContext,
} from "../transactions/tenant-context";
import { DomainConflictError, DomainNotFoundError, DomainValidationError } from "./errors";

export const AMAZON_SECURITY_EMAIL = "security@amazon.com";
export const AMAZON_NOTIFICATION_WINDOW_MS = 24 * 60 * 60 * 1000;
export const AMAZON_ESCALATION_LEAD_MS = 4 * 60 * 60 * 1000;
export const MAX_NOTIFICATION_ATTEMPTS = 5;
export const RESEND_API_URL = "https://api.resend.com/emails";

export type SecurityIncidentNotificationStatus = "PENDING" | "SENT" | "FAILED" | "DEAD_LETTER";

export interface EmailDeliveryResult {
  readonly ok: boolean;
  readonly messageId?: string;
  readonly error?: string;
}

export interface IncidentEmailDeps {
  fetchImpl?: typeof fetch;
  apiKey?: string;
  fromEmail?: string;
  operatorEmail?: string;
}

export async function sendResendEmail(
  input: {
    to: string;
    subject: string;
    text: string;
  },
  deps?: IncidentEmailDeps
): Promise<EmailDeliveryResult> {
  const apiKey = (deps?.apiKey ?? process.env.RESEND_API_KEY ?? "").trim();
  const fromEmail = (deps?.fromEmail ?? process.env.INCIDENT_EMAIL_FROM ?? "").trim();
  const to = input.to.trim();

  if (!apiKey || !fromEmail || !to) {
    return {
      ok: false,
      error: "RESEND_API_KEY, INCIDENT_EMAIL_FROM, and recipient email are required.",
    };
  }

  const fetchFn = deps?.fetchImpl ?? fetch;
  try {
    const res = await fetchFn(RESEND_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [to],
        subject: input.subject,
        text: input.text,
      }),
    });

    if (!res.ok) {
      const bodyText = await res.text().catch(() => "");
      return {
        ok: false,
        error: `Resend HTTP ${res.status}: ${bodyText.slice(0, 200)}`,
      };
    }

    const json = (await res.json()) as { id?: unknown };
    if (typeof json?.id !== "string" || !json.id.trim()) {
      return {
        ok: false,
        error: "Resend returned 2xx without a valid message id.",
      };
    }

    return { ok: true, messageId: json.id.trim() };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Resend transport error",
    };
  }
}

export type SecurityIncidentSeverityLevel = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
export type SecurityIncidentLifecycleStatus =
  | "DETECTED"
  | "CONTAINED"
  | "INVESTIGATING"
  | "REMEDIATED"
  | "CLOSED";

export function calculateAmazonNotificationDeadline(detectedAt: Date): Date {
  if (!(detectedAt instanceof Date) || Number.isNaN(detectedAt.getTime())) {
    throw new DomainValidationError("Valid detectedAt timestamp is required.");
  }
  return new Date(detectedAt.getTime() + AMAZON_NOTIFICATION_WINDOW_MS);
}

export function isAmazonNotificationEscalationDue(
  incident: {
    readonly involvesAmazonInformation: boolean;
    readonly amazonNotifyDeadlineAt: Date | null;
    readonly amazonNotifiedAt: Date | null;
  },
  now: Date = new Date()
): boolean {
  if (!incident.involvesAmazonInformation || incident.amazonNotifiedAt || !incident.amazonNotifyDeadlineAt) {
    return false;
  }
  return now.getTime() >= incident.amazonNotifyDeadlineAt.getTime() - AMAZON_ESCALATION_LEAD_MS;
}

export async function createSecurityIncident(
  ctx: PlatformAdminContext,
  input: {
    incidentCode: string;
    severity: SecurityIncidentSeverityLevel;
    title: string;
    summary: string;
    detectedAt: Date;
    timezone?: string;
    involvesAmazonInformation: boolean;
  }
) {
  assertPlatformAdminContext(ctx);
  if (!input.incidentCode.trim() || !input.title.trim()) {
    throw new DomainValidationError("incidentCode and title are required.");
  }

  const amazonNotifyDeadlineAt = input.involvesAmazonInformation
    ? calculateAmazonNotificationDeadline(input.detectedAt)
    : null;

  return prisma.$transaction(async (tx) => {
    const incident = await tx.securityIncident.create({
      data: {
        incidentCode: input.incidentCode.trim(),
        severity: input.severity,
        status: "DETECTED",
        title: input.title.trim(),
        summary: input.summary.trim(),
        detectedAt: input.detectedAt,
        timezone: input.timezone?.trim() || "Asia/Kolkata",
        ownerId: ctx.actorId,
        involvesAmazonInformation: input.involvesAmazonInformation,
        amazonNotifyDeadlineAt,
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: ctx.actorId,
        workspaceId: null,
        action: "SECURITY_INCIDENT_CREATED",
        resource: "SecurityIncident",
        resourceId: incident.id,
        metadata: {
          incidentId: incident.id,
          incidentCode: incident.incidentCode,
          severity: incident.severity,
          involvesAmazonInformation: incident.involvesAmazonInformation,
          amazonNotifyDeadlineAt: amazonNotifyDeadlineAt?.toISOString() ?? null,
        },
      },
    });

    return incident;
  });
}

export async function recordAmazonSecurityNotification(
  ctx: PlatformAdminContext,
  input: {
    incidentId: string;
    notifiedAt: Date;
    sender: string;
    method: string;
    evidenceRef: string;
  }
) {
  assertPlatformAdminContext(ctx);
  if (!input.sender.trim() || !input.method.trim() || !input.evidenceRef.trim()) {
    throw new DomainValidationError("sender, method, and evidenceRef are required.");
  }

  return prisma.$transaction(async (tx) => {
    const existing = await tx.securityIncident.findUnique({ where: { id: input.incidentId } });
    if (!existing) {
      throw new DomainNotFoundError("SecurityIncident not found.");
    }
    if (!existing.involvesAmazonInformation) {
      throw new DomainConflictError("Incident is not flagged as involving Amazon Information.");
    }

    const updated = await tx.securityIncident.update({
      where: { id: existing.id },
      data: {
        amazonNotifiedAt: input.notifiedAt,
        amazonNotifyRecipient: AMAZON_SECURITY_EMAIL,
        amazonNotifySender: input.sender.trim(),
        amazonNotifyMethod: input.method.trim(),
        amazonNotifyEvidenceRef: input.evidenceRef.trim(),
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: ctx.actorId,
        workspaceId: null,
        action: "AMAZON_SECURITY_NOTIFIED",
        resource: "SecurityIncident",
        resourceId: updated.id,
        metadata: {
          incidentId: updated.id,
          incidentCode: updated.incidentCode,
          recipient: AMAZON_SECURITY_EMAIL,
          notifiedAt: input.notifiedAt.toISOString(),
          evidenceRef: input.evidenceRef.trim(),
        },
      },
    });

    return updated;
  });
}

export async function checkAndEscalateDueAmazonIncidents(
  ctx: PlatformAdminContext,
  now: Date = new Date()
): Promise<{ escalatedCount: number; incidentIds: string[] }> {
  assertPlatformAdminContext(ctx);
  const openIncidents = await prisma.securityIncident.findMany({
    where: {
      involvesAmazonInformation: true,
      amazonNotifiedAt: null,
      status: { not: "CLOSED" },
    },
  });

  const due = openIncidents.filter((inc) => isAmazonNotificationEscalationDue(inc, now));
  const escalatedIds: string[] = [];

  for (const inc of due) {
    await prisma.auditLog.create({
      data: {
        actorId: ctx.actorId,
        workspaceId: null,
        action: "AMAZON_NOTIFICATION_ESCALATION_TRIGGERED",
        resource: "SecurityIncident",
        resourceId: inc.id,
        metadata: {
          incidentCode: inc.incidentCode,
          amazonNotifyDeadlineAt: inc.amazonNotifyDeadlineAt?.toISOString() ?? null,
          recipient: AMAZON_SECURITY_EMAIL,
        },
      },
    });
    escalatedIds.push(inc.id);
  }

  return { escalatedCount: escalatedIds.length, incidentIds: escalatedIds };
}

export async function dispatchAmazonSecurityNotification(
  ctx: PlatformAdminContext,
  input: {
    incidentId: string;
    senderEmail?: string;
    now?: Date;
  },
  deps?: IncidentEmailDeps
) {
  assertPlatformAdminContext(ctx);
  const existing = await prisma.securityIncident.findUnique({
    where: { id: input.incidentId },
  });
  if (!existing) {
    throw new DomainNotFoundError("Security incident not found.");
  }
  if (!existing.involvesAmazonInformation) {
    throw new DomainConflictError("Incident does not involve Amazon Information.");
  }

  const fromEmail = (input.senderEmail ?? deps?.fromEmail ?? process.env.INCIDENT_EMAIL_FROM ?? "").trim();
  const delivery = await sendResendEmail(
    {
      to: AMAZON_SECURITY_EMAIL,
      subject: `[SelloOMS Security Incident ${existing.incidentCode}] ${existing.title}`,
      text: [
        `Incident Code: ${existing.incidentCode}`,
        `Severity: ${existing.severity}`,
        `Detected At: ${existing.detectedAt.toISOString()} (${existing.timezone})`,
        `Summary: ${existing.summary}`,
        `Containment: ${existing.containmentNotes ?? "In progress"}`,
      ].join("\n"),
    },
    { ...deps, fromEmail }
  );

  if (!delivery.ok || !delivery.messageId) {
    throw new DomainConflictError(
      `Failed to deliver notification to ${AMAZON_SECURITY_EMAIL}: ${delivery.error ?? "unknown error"}`
    );
  }

  return recordAmazonSecurityNotification(ctx, {
    incidentId: existing.id,
    sender: fromEmail,
    method: "RESEND_EMAIL",
    evidenceRef: delivery.messageId,
    notifiedAt: input.now ?? new Date(),
  });
}

export async function runScheduledAmazonIncidentEscalationCheck(
  now: Date = new Date(),
  deps?: IncidentEmailDeps
): Promise<{
  escalatedCount: number;
  incidentIds: string[];
  deliveredCount: number;
  failedCount: number;
  deadLetterCount: number;
}> {
  const openIncidents = await prisma.securityIncident.findMany({
    where: {
      status: { not: "CLOSED" },
    },
  });

  const operatorEmail = (deps?.operatorEmail ?? process.env.INCIDENT_ALERT_EMAIL_TO ?? "").trim();
  const escalatedIds: string[] = [];
  let deliveredCount = 0;
  let failedCount = 0;
  let deadLetterCount = 0;

  for (const inc of openIncidents) {
    // 1. Independent initial operator notification
    const needsInitialAlert =
      (inc.notificationStatus === "PENDING" || inc.notificationStatus === "FAILED") &&
      !inc.operatorNotifiedAt &&
      inc.notificationAttempts < MAX_NOTIFICATION_ATTEMPTS;

    if (needsInitialAlert) {
      const delivery = operatorEmail
        ? await sendResendEmail(
            {
              to: operatorEmail,
              subject: `[SelloOMS Security Alert] ${inc.incidentCode}: ${inc.title}`,
              text: [
                `Incident Code: ${inc.incidentCode}`,
                `Severity: ${inc.severity}`,
                `Detected At: ${inc.detectedAt.toISOString()}`,
                `Amazon Deadline: ${inc.amazonNotifyDeadlineAt?.toISOString() ?? "N/A"}`,
                `Summary: ${inc.summary}`,
              ].join("\n"),
            },
            deps
          )
        : { ok: false, error: "INCIDENT_ALERT_EMAIL_TO is not configured." };

      const nextAttempts = inc.notificationAttempts + 1;
      if (delivery.ok && delivery.messageId) {
        deliveredCount += 1;
        await prisma.securityIncident.update({
          where: { id: inc.id },
          data: {
            notificationStatus: "SENT",
            notificationAttempts: nextAttempts,
            lastNotificationAttemptAt: now,
            lastNotificationError: null,
            operatorNotifiedAt: now,
            operatorAlertMessageId: delivery.messageId,
          },
        });
      } else {
        const exhausted = nextAttempts >= MAX_NOTIFICATION_ATTEMPTS;
        if (exhausted) deadLetterCount += 1;
        else failedCount += 1;
        await prisma.securityIncident.update({
          where: { id: inc.id },
          data: {
            notificationStatus: exhausted ? "DEAD_LETTER" : "FAILED",
            notificationAttempts: nextAttempts,
            lastNotificationAttemptAt: now,
            lastNotificationError: delivery.error ?? "Unknown delivery error",
          },
        });
      }
    }

    // 2. Independent 20-hour urgent Amazon escalation reminder
    const escalationDue = isAmazonNotificationEscalationDue(inc, now);
    if (!escalationDue) {
      continue;
    }

    const escStatus = (inc as { escalationStatus?: string }).escalationStatus ?? "PENDING";
    const escAttempts = (inc as { escalationAttempts?: number }).escalationAttempts ?? 0;
    const escNotifiedAt = (inc as { escalationNotifiedAt?: Date | null }).escalationNotifiedAt ?? null;

    const needsEscalationReminder =
      (escStatus === "PENDING" || escStatus === "FAILED") &&
      !escNotifiedAt &&
      escAttempts < MAX_NOTIFICATION_ATTEMPTS;

    if (needsEscalationReminder) {
      const escDelivery = operatorEmail
        ? await sendResendEmail(
            {
              to: operatorEmail,
              subject: `[SelloOMS URGENT 24H ESCALATION] ${inc.incidentCode}: ${inc.title}`,
              text: [
                `URGENT: Amazon 24-hour notification deadline approaching.`,
                `Incident Code: ${inc.incidentCode}`,
                `Severity: ${inc.severity}`,
                `Detected At: ${inc.detectedAt.toISOString()}`,
                `Amazon Deadline: ${inc.amazonNotifyDeadlineAt?.toISOString() ?? "N/A"}`,
                `Summary: ${inc.summary}`,
              ].join("\n"),
            },
            deps
          )
        : { ok: false, error: "INCIDENT_ALERT_EMAIL_TO is not configured." };

      const nextEscAttempts = escAttempts + 1;
      if (escDelivery.ok && escDelivery.messageId) {
        deliveredCount += 1;
        await prisma.securityIncident.update({
          where: { id: inc.id },
          data: {
            escalationStatus: "SENT",
            escalationAttempts: nextEscAttempts,
            lastEscalationAttemptAt: now,
            lastEscalationError: null,
            escalationNotifiedAt: now,
            escalationAlertMessageId: escDelivery.messageId,
          },
        });
      } else {
        const exhausted = nextEscAttempts >= MAX_NOTIFICATION_ATTEMPTS;
        if (exhausted) deadLetterCount += 1;
        else failedCount += 1;
        await prisma.securityIncident.update({
          where: { id: inc.id },
          data: {
            escalationStatus: exhausted ? "DEAD_LETTER" : "FAILED",
            escalationAttempts: nextEscAttempts,
            lastEscalationAttemptAt: now,
            lastEscalationError: escDelivery.error ?? "Unknown delivery error",
          },
        });
      }
    }

    const existing = await prisma.auditLog.findFirst({
      where: {
        action: "AMAZON_NOTIFICATION_ESCALATION_TRIGGERED",
        resource: "SecurityIncident",
        resourceId: inc.id,
      },
    });
    if (existing) {
      continue;
    }

    await prisma.auditLog.create({
      data: {
        actorId: inc.ownerId,
        workspaceId: null,
        action: "AMAZON_NOTIFICATION_ESCALATION_TRIGGERED",
        resource: "SecurityIncident",
        resourceId: inc.id,
        metadata: {
          incidentCode: inc.incidentCode,
          amazonNotifyDeadlineAt: inc.amazonNotifyDeadlineAt?.toISOString() ?? null,
          recipient: AMAZON_SECURITY_EMAIL,
        },
      },
    });
    escalatedIds.push(inc.id);
  }

  return {
    escalatedCount: escalatedIds.length,
    incidentIds: escalatedIds,
    deliveredCount,
    failedCount,
    deadLetterCount,
  };
}
