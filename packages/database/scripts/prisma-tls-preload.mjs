import { X509Certificate } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const DEFAULT_CA_RELATIVE_PATH = "certs/prod-ca-2021.crt";

function findMonorepoRoot(startDir) {
  let currentDir = path.resolve(startDir);
  while (currentDir && currentDir !== path.parse(currentDir).root) {
    const pkgPath = path.join(currentDir, "package.json");
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
        if (pkg.name === "oms" && Array.isArray(pkg.workspaces)) {
          return currentDir;
        }
      } catch {
        // Continue walking upwards
      }
    }
    currentDir = path.dirname(currentDir);
  }
  return process.cwd();
}

function resolveValidatedCaPath() {
  const rootDir = findMonorepoRoot(import.meta.dirname);
  const configured =
    process.env.DATABASE_SSL_ROOT_CERT?.trim() ||
    process.env.PGSSLROOTCERT?.trim() ||
    DEFAULT_CA_RELATIVE_PATH;
  const certPath = (
    path.isAbsolute(configured) ? path.normalize(configured) : path.resolve(rootDir, configured)
  ).replace(/\\/g, "/");

  let pem;
  try {
    pem = fs.readFileSync(certPath, "utf8");
  } catch {
    throw new Error(`Prisma CLI TLS CA certificate missing or unreadable at "${certPath}"`);
  }

  const parsed = new X509Certificate(pem);
  const now = Date.now();
  if (now < Date.parse(parsed.validFrom) || now > Date.parse(parsed.validTo)) {
    throw new Error(`Prisma CLI TLS CA certificate at "${certPath}" is expired or not yet valid`);
  }
  return certPath;
}

const certPath = resolveValidatedCaPath();
for (const key of ["DATABASE_URL", "DIRECT_URL"]) {
  const raw = process.env[key]?.trim();
  if (!raw) continue;
  try {
    const u = new URL(raw);
    u.searchParams.set("sslmode", "verify-full");
    u.searchParams.set("sslrootcert", certPath);
    process.env[key] = u.toString();
  } catch {
    // Let Prisma report invalid URLs normally
  }
}
