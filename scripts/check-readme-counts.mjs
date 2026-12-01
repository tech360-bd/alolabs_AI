#!/usr/bin/env node
/**
 * README count drift checker.
 *
 * The README states two load-bearing numbers — the Prisma model count and the API
 * route count — and both had drifted 16 behind reality (272/557 advertised against
 * 288/573 actual). A stale headline figure is not cosmetic: it was the first thing
 * a reviewing engineer checked, and it was wrong, which makes every other claim in
 * the document provisional.
 *
 * This script derives the numbers from the repository and fails if the README
 * disagrees, so the counts cannot silently rot again. Run in CI.
 *
 * Usage: node scripts/check-readme-counts.mjs [--fix]
 */

import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const README = path.join(root, 'README.md');
const SCHEMA = path.join(root, 'prisma/schema.prisma');
const APP = path.join(root, 'src/app');

function countModels() {
  const src = fs.readFileSync(SCHEMA, 'utf8');
  return (src.match(/^model\s+\w+\s*\{/gm) ?? []).length;
}

function countRoutes(dir) {
  let n = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) n += countRoutes(full);
    else if (entry.name === 'route.ts') n++;
  }
  return n;
}

const models = countModels();
const routes = countRoutes(APP);
const readme = fs.readFileSync(README, 'utf8');
const fix = process.argv.includes('--fix');

// Every (number, noun) pair the README asserts, so a stale figure anywhere fails.
const patterns = [
  [/\*\*(\d+) Prisma models\*\*/g, models, 'Prisma models'],
  [/\*\*(\d+) Prisma Data Models\*\*/g, models, 'Prisma Data Models'],
  [/\*\*(\d+) API routes\*\*/g, routes, 'API routes'],
  [/\*\*(\d+) REST API Routes\*\*/g, routes, 'REST API Routes'],
  [/(\d+) models, SQLite datasource/g, models, 'models, SQLite datasource'],
  [/(\d+) models, MySQL datasource/g, models, 'models, MySQL datasource'],
  [/(\d+) API routes\n/g, routes, 'API routes (tree)'],
];

const problems = [];
for (const [re, actual, label] of patterns) {
  for (const m of readme.matchAll(re)) {
    const claimed = Number(m[1]);
    if (claimed !== actual) problems.push({ label, claimed, actual });
  }
}

if (problems.length === 0) {
  console.log(`check-readme-counts: OK (${models} models, ${routes} routes)`);
  process.exit(0);
}

const unique = [...new Map(problems.map((p) => [`${p.label}:${p.claimed}`, p])).values()];

if (fix) {
  let out = readme;
  for (const p of unique) {
    out = out.replaceAll(String(p.claimed), String(p.actual));
  }
  fs.writeFileSync(README, out);
  console.log(`check-readme-counts: rewrote ${unique.length} stale figure(s)`);
  process.exit(0);
}

console.error('check-readme-counts: README claims disagree with the repository.');
for (const p of unique) {
  console.error(`  - ${p.label}: README says ${p.claimed}, actual is ${p.actual}`);
}
console.error('\nRun `node scripts/check-readme-counts.mjs --fix` and review the diff.');
process.exit(1);
