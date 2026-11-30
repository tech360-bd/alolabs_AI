#!/usr/bin/env node
/**
 * Lockfile agreement checker (Finding 9).
 *
 * The repository commits two lockfiles and uses both for the same purpose:
 *
 *   bun.lock          -> packageManager field, everyCI job (`bun install --frozen-lockfile`)
 *   package-lock.json -> Dockerfile:9 and Dockerfile builders (`npm ci`)
 *
 * Nothing verified they agreed. CI proves the tree built from bun.lock passes;
 * the image that actually ships is built from package-lock.json. A dependency
 * added with `bun add` updates bun.lock only, CI stays green, and the deploy
 * fails — or, worse, succeeds and ships a different resolved tree than the one
 * that was tested.
 *
 * WHAT THIS CHECKS
 * ----------------
 *  1. HARD FAIL — a dependency declared in package.json that either lockfile does
 *     not resolve. This is the deploy-breaking case and it is deterministic.
 *  2. HARD FAIL — a `workspace:` / file: dependency that cannot be satisfied.
 *  3. HARD FAIL — lockfiles declaring different root package names/versions.
 *  4. REPORTED — packages whose resolved version SETS differ between the two
 *     lockfiles. This is real divergence (bun and npm dedupe differently), but it
 *     is not automatically a defect and failing on it would block every commit.
 *     It is printed so the divergence is visible instead of assumed zero.
 *
 * Exit codes: 0 = no blocking problem, 1 = blocking problem.
 *
 * Usage: node scripts/check-lockfiles.mjs [--verbose]
 */

import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const verbose = process.argv.includes('--verbose');

/** bun.lock is JSONC (trailing commas, unquoted keys allowed). Normalise it. */
function readJsonc(file) {
  let text = fs.readFileSync(file, 'utf8');
  // Strip trailing commas. A comma inside a string is preserved because the
  // replacement requires the comma to be followed by a closing brace/bracket.
  text = text.replace(/,(\s*[}\]])/g, '$1');
  return JSON.parse(text);
}

function fail(msg) {
  console.error(`check-lockfiles: ${msg}`);
  process.exitCode = 1;
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const bunPath = path.join(root, 'bun.lock');
const npmPath = path.join(root, 'package-lock.json');
if (!fs.existsSync(bunPath) || !fs.existsSync(npmPath)) {
  console.error('check-lockfiles: expected both bun.lock and package-lock.json at the repo root');
  process.exit(1);
}

const bun = readJsonc(bunPath);
const npm = JSON.parse(fs.readFileSync(npmPath, 'utf8'));

// ─── Extract resolved package -> Set<version> from each lockfile ──────────────

const bunVersions = new Map();
for (const [key, value] of Object.entries(bun.packages ?? {})) {
  if (key === '' || !Array.isArray(value) || typeof value[0] !== 'string') continue;
  // Identity strings look like "name@1.2.3" or "@scope/name@1.2.3".
  const at = value[0].lastIndexOf('@');
  if (at <= 0) continue;
  const name = value[0].slice(0, at);
  const version = value[0].slice(at + 1);
  if (!bunVersions.has(name)) bunVersions.set(name, new Set());
  bunVersions.get(name).add(version);
}

const npmVersions = new Map();
for (const [key, value] of Object.entries(npm.packages ?? {})) {
  if (!key.startsWith('node_modules/') || !value?.version) continue;
  const name = key.slice('node_modules/'.length);
  // Nested paths ("node_modules/a/node_modules/b") describe a second copy of a
  // package; record it so the set comparison is honest about duplication.
  const flat = name.includes('node_modules/') ? name.split('node_modules/').pop() : name;
  if (!npmVersions.has(flat)) npmVersions.set(flat, new Set());
  npmVersions.get(flat).add(value.version);
}

// ─── 1/2. Every declared dependency must resolve in BOTH lockfiles ───────────

const declared = {
  ...(pkg.dependencies ?? {}),
  ...(pkg.devDependencies ?? {}),
  ...(pkg.optionalDependencies ?? {}),
};

// Workspace members are linked, not downloaded, and legitimately appear in only
// one lockfile. They are read from the `workspaces` globs, not assumed.
const workspaceNames = new Set();
for (const pattern of pkg.workspaces ?? []) {
  const dir = path.join(root, pattern.replace(/\/\*$/, ''));
  if (!fs.existsSync(dir)) continue;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifest = path.join(dir, entry.name, 'package.json');
    if (!fs.existsSync(manifest)) continue;
    try {
      const w = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      if (w.name) workspaceNames.add(w.name);
    } catch {
      /* an unreadable workspace manifest is a different problem */
    }
  }
}

const missing = [];
for (const name of Object.keys(declared)) {
  if (workspaceNames.has(name)) continue;
  const inBun = bunVersions.has(name);
  const inNpm = npmVersions.has(name);
  if (!inBun || !inNpm) missing.push({ name, inBun, inNpm });
}

if (missing.length > 0) {
  fail(`${missing.length} declared dependency(ies) are absent from a lockfile:`);
  for (const m of missing) {
    const where = [m.inBun ? null : 'bun.lock', m.inNpm ? null : 'package-lock.json']
      .filter(Boolean)
      .join(' + ');
    console.error(`  - ${m.name} is missing from ${where}`);
  }
  console.error('  A dependency in package.json but not in a lockfile breaks `npm ci`');
  console.error('  (Dockerfile) or `bun install --frozen-lockfile` (CI). Regenerate both.');
}

// ─── 3. The two lockfiles must describe the same root package ────────────────

const npmRoot = npm.packages?.[''] ?? {};
if (npmRoot.name && pkg.name && npmRoot.name !== pkg.name) {
  fail(`package-lock.json describes "${npmRoot.name}" but package.json is "${pkg.name}"`);
}
if (npmRoot.version && pkg.version && npmRoot.version !== pkg.version) {
  fail(`package-lock.json is at version ${npmRoot.version}, package.json at ${pkg.version}`);
}

// ─── 4. Report version-set divergence (informational) ────────────────────────

const onlyBun = [];
const onlyNpm = [];
const differing = [];
for (const name of new Set([...bunVersions.keys(), ...npmVersions.keys()])) {
  if (workspaceNames.has(name)) continue;
  const b = bunVersions.get(name);
  const n = npmVersions.get(name);
  if (!b) { onlyNpm.push(name); continue; }
  if (!n) { onlyBun.push(name); continue; }
  const bs = [...b].sort().join(',');
  const ns = [...n].sort().join(',');
  if (bs !== ns) differing.push({ name, npm: ns, bun: bs });
}

if (onlyNpm.length > 0) {
  console.warn(`check-lockfiles: WARNING — ${onlyNpm.length} package(s) resolve only via npm:`);
  for (const n of onlyNpm.slice(0, verbose ? Infinity : 10)) console.warn(`  - ${n}`);
}
if (onlyBun.length > 0) {
  console.warn(`check-lockfiles: WARNING — ${onlyBun.length} package(s) resolve only via bun:`);
  for (const n of onlyBun.slice(0, verbose ? Infinity : 10)) console.warn(`  - ${n}`);
}
if (differing.length > 0) {
  console.warn(
    `check-lockfiles: WARNING — ${differing.length} package(s) resolve to different version sets`,
  );
  console.warn('  CI tests the bun tree; the Docker image ships the npm tree. Not blocking,');
  console.warn('  but the tested and shipped dependency graph is not identical.');
  for (const d of differing.slice(0, verbose ? Infinity : 8)) {
    console.warn(`  - ${d.name}: npm{${d.npm}} bun{${d.bun}}`);
  }
  if (!verbose && differing.length > 8) {
    console.warn(`  ... and ${differing.length - 8} more (run with --verbose)`);
  }
}

if (process.exitCode) {
  process.exit(1);
}

console.log(
  `check-lockfiles: OK — ${Object.keys(declared).length} declared dependencies resolve in both ` +
    `lockfiles (${bunVersions.size} bun / ${npmVersions.size} npm packages), ` +
    `${differing.length} version-set divergence(s) reported above.`,
);
