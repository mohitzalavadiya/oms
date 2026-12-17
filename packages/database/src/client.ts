import { X509Certificate } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

export const DEFAULT_SUPABASE_CA_RELATIVE_PATH = "certs/prod-ca-2021.crt";

export interface LoadedCaCertificate {
  readonly path: string;
  readonly pem: string;
}

function findMonorepoRootFrom(startDir: string): string | null {
  let currentDir = path.resolve(startDir);
  while (currentDir && currentDir !== path.parse(currentDir).root) {
    const pkgPath = path.join(currentDir, "package.json");
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
          name?: string;
          workspaces?: unknown;
        };
        if (pkg.name === "oms" && Array.isArray(pkg.workspaces)) {
          return currentDir;
        }
      } catch {
        // Continue walking upwards
      }
    }
    const certCandidate = path.join(currentDir, DEFAULT_SUPABASE_CA_RELATIVE_PATH);
    if (fs.existsSync(certCandidate)) {
      return currentDir;
    }
    currentDir = path.dirname(currentDir);
  }
  return null;
}

function resolveMonorepoRoot(): string {
  const candidates: string[] = [];
  if (typeof __dirname === "string" && __dirname.trim().length > 0) {
    candidates.push(__dirname);
  }
  candidates.push(process.cwd());

  for (const candidate of candidates) {
    const found = findMonorepoRootFrom(candidate);
    if (found) {
      return found;
    }
  }
  return process.cwd();
}

/**
 * Resolves the Supabase CA certificate path reliably from the monorepo root,
 * regardless of the caller's working directory or bundler virtual __dirname (e.g. Turbopack).
 */
export function resolveDatabaseCaCertPath(
  overridePath?: string,
  env: Record<string, string | undefined> = process.env
): string {
  const rootDir = resolveMonorepoRoot();
  const configured =
    overridePath?.trim() ||
    env.DATABASE_SSL_ROOT_CERT?.trim() ||
    env.PGSSLROOTCERT?.trim() ||
    DEFAULT_SUPABASE_CA_RELATIVE_PATH;

  const resolved = path.isAbsolute(configured)
    ? path.normalize(configured)
    : path.resolve(rootDir, configured);
  return resolved.replace(/\\/g, "/");
}

/**
 * Loads and validates the X.509 PEM CA certificate.
 * Fails closed with a sanitized error if missing, unreadable, or invalid.
 * Never embeds certificate contents or secrets in error messages.
 */
export function loadDatabaseCaCertificate(
  overridePath?: string,
  env: Record<string, string | undefined> = process.env
): LoadedCaCertificate {
  const certPath = resolveDatabaseCaCertPath(overridePath, env);
  let pem: string;
  try {
    pem = fs.readFileSync(certPath, "utf8");
  } catch {
    throw new Error(`Database TLS CA certificate is missing or unreadable at "${certPath}"`);
  }

  if (
    !pem.includes("-----BEGIN CERTIFICATE-----") ||
    !pem.includes("-----END CERTIFICATE-----")
  ) {
    throw new Error(`Database TLS CA certificate at "${certPath}" is not a valid PEM certificate`);
  }

  let parsed: X509Certificate;
  try {
    parsed = new X509Certificate(pem);
  } catch {
    throw new Error(`Database TLS CA certificate at "${certPath}" failed X.509 parsing`);
  }

  const now = Date.now();
  const validFrom = Date.parse(parsed.validFrom);
  const validTo = Date.parse(parsed.validTo);
  if (!Number.isFinite(validFrom) || !Number.isFinite(validTo) || now < validFrom || now > validTo) {
    throw new Error(`Database TLS CA certificate at "${certPath}" is outside its validity window`);
  }

  return { path: certPath, pem };
}

/**
 * Enforces verified client-side TLS (`sslmode=verify-full` + `sslrootcert`)
 * on PostgreSQL/Supavisor connection URLs while preserving pooling parameters.
 * Fails closed if the CA certificate cannot be loaded or validated.
 */
export function enforceDatabaseTls(
  rawUrl: string,
  caOverridePath?: string,
  env: Record<string, string | undefined> = process.env
): string {
  const cert = loadDatabaseCaCertificate(caOverridePath, env);
  const trimmed = rawUrl.trim();
  const parsed = new URL(trimmed);
  parsed.searchParams.set("sslmode", "verify-full");
  parsed.searchParams.set("sslrootcert", cert.path);
  return parsed.toString();
}

export interface PrismaRuntimeConfig {
  readonly mode: "worker" | "web";
  readonly datasourceUrl: string | undefined;
}

/**
 * Resolves the runtime datasource URL with strict web/worker isolation:
 * - Worker (`OMS_WORKER_RUNTIME=1`): requires `WORKER_DATABASE_URL` (fails closed; never falls back to `DATABASE_URL` or `DIRECT_URL`).
 * - Web/default: uses `DATABASE_URL` when present (never reads `WORKER_DATABASE_URL` or `DIRECT_URL`).
 */
export function resolvePrismaRuntimeConfig(
  env: Record<string, string | undefined> = process.env
): PrismaRuntimeConfig {
  if (env.OMS_WORKER_RUNTIME === "1") {
    const workerUrl = env.WORKER_DATABASE_URL?.trim();
    if (!workerUrl) {
      throw new Error("Worker startup refused: WORKER_DATABASE_URL is required");
    }
    return {
      mode: "worker",
      datasourceUrl: enforceDatabaseTls(workerUrl, undefined, env),
    };
  }

  const webUrl = env.DATABASE_URL?.trim();
  return {
    mode: "web",
    datasourceUrl: webUrl ? enforceDatabaseTls(webUrl, undefined, env) : undefined,
  };
}

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

const runtimeConfig = resolvePrismaRuntimeConfig(process.env);

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    ...(runtimeConfig.datasourceUrl
      ? { datasources: { db: { url: runtimeConfig.datasourceUrl } } }
      : {}),
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
    // Bounded remote-database latency accommodation for PgBouncer interactive transactions.
    transactionOptions: {
      maxWait: 5_000,
      timeout: 15_000,
    },
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
