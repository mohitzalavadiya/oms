import fs from "node:fs";
import path from "node:path";

/**
 * Walks up from `startDir` to locate the `oms` monorepo root (`package.json` with `name === "oms"`).
 */
export function findMonorepoRoot(startDir: string = process.cwd()): string | null {
  let currentDir = path.resolve(startDir);
  const fsRoot = path.parse(currentDir).root;

  while (currentDir && currentDir !== fsRoot) {
    const pkgPath = path.join(currentDir, "package.json");
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
          name?: unknown;
          workspaces?: unknown;
        };
        if (pkg.name === "oms" && Array.isArray(pkg.workspaces)) {
          return currentDir;
        }
      } catch {
        // Continue walking upwards
      }
    }
    const parent = path.dirname(currentDir);
    if (parent === currentDir) break;
    currentDir = parent;
  }

  return null;
}

/**
 * Canonical OMS Monorepo Environment Precedence Policy (highest -> lowest):
 * 1. Pre-existing `process.env` variables (never overwritten)
 * 2. App-level `apps/web/.env.local`
 * 3. Repository root `.env.local`
 * 4. App-level `apps/web/.env`
 * 5. Repository root `.env`
 *
 * Returns existing `.env.local` and `.env` paths in highest-to-lowest priority order
 * consistently whether launched from repository root or `apps/web`.
 */
export function resolveMonorepoEnvFiles(startDir: string = process.cwd()): string[] {
  const cwdResolved = path.resolve(startDir);
  const monorepoRoot = findMonorepoRoot(cwdResolved);

  let appDir = cwdResolved;
  if (monorepoRoot && path.normalize(cwdResolved) === path.normalize(monorepoRoot)) {
    const defaultWebDir = path.join(monorepoRoot, "apps", "web");
    if (fs.existsSync(defaultWebDir)) {
      appDir = defaultWebDir;
    }
  }

  const candidates = [
    path.join(appDir, ".env.local"),
    ...(monorepoRoot ? [path.join(monorepoRoot, ".env.local")] : []),
    path.join(appDir, ".env"),
    ...(monorepoRoot ? [path.join(monorepoRoot, ".env")] : []),
  ];

  const seen = new Set<string>();
  const existing: string[] = [];
  for (const candidate of candidates) {
    const normalized = path.normalize(candidate);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    if (fs.existsSync(normalized)) {
      existing.push(normalized);
    }
  }
  return existing;
}

/**
 * Loads existing monorepo env files via Node 22 `process.loadEnvFile` without overwriting
 * any already-defined `process.env` variable and without printing any values.
 */
export function loadMonorepoEnvFiles(
  startDir: string = process.cwd(),
  loadFn: ((filePath: string) => void) | null = typeof process.loadEnvFile === "function"
    ? process.loadEnvFile.bind(process)
    : null
): string[] {
  if (typeof loadFn !== "function") {
    return [];
  }

  const loaded: string[] = [];
  for (const filePath of resolveMonorepoEnvFiles(startDir)) {
    try {
      loadFn(filePath);
      loaded.push(filePath);
    } catch {
      // Ignore individual unreadable env files; caller validates required vars
    }
  }
  return loaded;
}

export { getMissingServerAuthEnvVars } from "./auth-env";
