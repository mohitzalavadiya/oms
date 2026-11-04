#!/usr/bin/env node
import { createRequire } from 'node:module';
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

const rootEnv = path.join(rootDir, '.env');

// Resolve the Prisma CLI entry point portably via Node module resolution
const prismaEntry = require.resolve('prisma/build/index.js');

// Build Node execution arguments with native Node 22 --env-file-if-exists
const nodeArgs = [
  `--env-file-if-exists=${rootEnv}`,
  prismaEntry,
  ...process.argv.slice(2)
];

const result = spawnSync(process.execPath, nodeArgs, {
  stdio: 'inherit',
  env: process.env
});

process.exit(result.status ?? 0);
