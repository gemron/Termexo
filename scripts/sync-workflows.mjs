#!/usr/bin/env node
/**
 * Keeps the portable workflow module (`apps/desktop-ui/src/app/workflows/`)
 * identical between Termexo (canonical source) and sibling Termexo-Fleet.
 *
 * Usage:
 *   node scripts/sync-workflows.mjs --check   # exits non-zero on drift
 *   node scripts/sync-workflows.mjs --sync    # mirrors Termexo -> Termexo-Fleet
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fleetRoot = process.env.TERMEXO_FLEET_DIR
  ? path.resolve(process.env.TERMEXO_FLEET_DIR)
  : path.resolve(root, '..', 'Termexo-Fleet');

const sourceDir = path.join(root, 'apps', 'desktop-ui', 'src', 'app', 'workflows');
const targetDir = path.join(fleetRoot, 'apps', 'desktop-ui', 'src', 'app', 'workflows');

const mode = process.argv.includes('--sync') ? 'sync' : 'check';

if (!fs.existsSync(sourceDir)) {
  console.error(`Source directory missing: ${sourceDir}`);
  process.exit(1);
}
if (!fs.existsSync(fleetRoot)) {
  console.log(`Sibling Termexo-Fleet repository not found at ${fleetRoot}; skipping.`);
  process.exit(0);
}

const sourceFiles = fs.readdirSync(sourceDir).sort();
if (mode === 'sync') {
  fs.mkdirSync(targetDir, { recursive: true });
  const existing = new Set(fs.readdirSync(targetDir));
  for (const name of sourceFiles) {
    fs.copyFileSync(path.join(sourceDir, name), path.join(targetDir, name));
    existing.delete(name);
  }
  for (const extra of existing) {
    fs.unlinkSync(path.join(targetDir, extra));
  }
  console.log(`Synced ${sourceFiles.length} workflow files from Termexo -> Termexo-Fleet.`);
  process.exit(0);
}

const drifts = [];
if (!fs.existsSync(targetDir)) {
  drifts.push(`Target directory missing: ${targetDir}`);
} else {
  const targetFiles = fs.readdirSync(targetDir).sort();
  const all = new Set([...sourceFiles, ...targetFiles]);
  for (const name of [...all].sort()) {
    const a = path.join(sourceDir, name);
    const b = path.join(targetDir, name);
    if (!fs.existsSync(a)) {
      drifts.push(`Extra file in Fleet: ${name}`);
    } else if (!fs.existsSync(b)) {
      drifts.push(`Missing file in Fleet: ${name}`);
    } else if (!fs.readFileSync(a).equals(fs.readFileSync(b))) {
      drifts.push(`Content differs: ${name}`);
    }
  }
}

if (drifts.length) {
  console.error('Workflow module drift detected between Termexo and Termexo-Fleet:');
  for (const item of drifts) console.error(`  - ${item}`);
  console.error('Run: node scripts/sync-workflows.mjs --sync');
  process.exit(1);
}

console.log(`Workflow module in sync (${sourceFiles.length} files identical across Termexo and Fleet).`);
