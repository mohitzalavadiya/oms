const SENSITIVE_KEY_PATTERN =
  /(token|secret|password|authorization|encryptedpayload|encryptionkey|masterkey|credentialencryptionkeys|ciphertext|^ct$|^iv$|authtag|^tag$|^edek$|cookie|database_url|direct_url|connectionstring|dsn)/i;

export function redactLogString(raw: string): string {
  return raw
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "postgresql://[REDACTED]")
    .replace(/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]")
    .replace(
      /(token|secret|password|authorization|encryptedpayload|hmac|apikey|api_key|cookie)\s*[:=]\s*[^\s,;]+/gi,
      "$1=[REDACTED]"
    );
}

function sanitizeLogValue(value: unknown, depth = 0): unknown {
  if (depth > 4) {
    return "[TRUNCATED]";
  }
  if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    return redactLogString(value);
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactLogString(value.message),
      code: (value as { code?: unknown }).code,
      reason: (value as { reason?: unknown }).reason,
    };
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => sanitizeLogValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeLogValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export interface WorkerLogger {
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
}

export function createWorkerLogger(
  sink: (line: string) => void = (line) => console.log(line)
): WorkerLogger {
  function emit(level: "info" | "warn" | "error", event: string, fields?: Record<string, unknown>) {
    const record = {
      ts: new Date().toISOString(),
      level,
      event,
      ...(fields ? (sanitizeLogValue(fields) as Record<string, unknown>) : {}),
    };
    sink(JSON.stringify(record));
  }

  return {
    info(event, fields) {
      emit("info", event, fields);
    },
    warn(event, fields) {
      emit("warn", event, fields);
    },
    error(event, fields) {
      emit("error", event, fields);
    },
  };
}
