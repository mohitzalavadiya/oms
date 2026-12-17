#!/usr/bin/env node
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);

// Dynamically locate the monorepo root directory
let currentDir = import.meta.dirname;
let rootDir = null;
while (currentDir && currentDir !== path.parse(currentDir).root) {
  const pkgPath = path.join(currentDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg.name === 'oms' && Array.isArray(pkg.workspaces)) {
        rootDir = currentDir;
        break;
      }
    } catch {
      // Continue walking upwards if parsing fails
    }
  }
  currentDir = path.dirname(currentDir);
}

// Fallback to relative traversal if root package.json detection fails
if (!rootDir) {
  rootDir = path.resolve(import.meta.dirname, '../../../');
}

const webDir = path.join(rootDir, 'apps', 'web');
const rootEnv = path.join(rootDir, '.env');
const webEnv = path.join(webDir, '.env');
const rootEnvLocal = path.join(rootDir, '.env.local');
const webEnvLocal = path.join(webDir, '.env.local');
const tlsPreloadUrl = pathToFileURL(path.join(import.meta.dirname, 'prisma-tls-preload.mjs')).href;

// Resolve the Prisma CLI entry point portably via Node module resolution
const prismaEntry = require.resolve('prisma/build/index.js');

// Canonical monorepo precedence:
//   process.env > apps/web/.env.local > root/.env.local > apps/web/.env > root/.env
// Node --env-file-if-exists preserves already-set process.env vars and lets later files override earlier ones.
const nodeArgs = [
  `--env-file-if-exists=${rootEnv}`,
  `--env-file-if-exists=${webEnv}`,
  `--env-file-if-exists=${rootEnvLocal}`,
  `--env-file-if-exists=${webEnvLocal}`,
  `--import=${tlsPreloadUrl}`,
  prismaEntry,
  ...process.argv.slice(2)
];

const result = spawnSync(process.execPath, nodeArgs, {
  stdio: 'inherit',
  env: process.env
});

process.exit(result.status ?? 0);
