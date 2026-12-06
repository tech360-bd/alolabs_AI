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
 *  2. HARD FAIL — a `workspace:` / file: dependency that cannot be satisfied,
 *     and a workspace listed in package.json that either lockfile does not
 *     describe (`npm ci` and `bun install --frozen-lockfile` both refuse to
 *     run in that state).
 *  3. HARD FAIL — lockfiles declaring different root package names/versions.
 *  4. REPORTED — packages whose resolved version SETS differ between the two
 *     lockfiles. This is real divergence (bun and npm dedupe differently), but it
 *     is not automatically a defect and failing on it would block every commit.
 *     It is printed so the divergence is visible instead of assumed zero, and
 *     each entry is classified: a version that exists only as a nested copy
 *     under a package the lockfile excludes on this platform (for example a
 *     `cpu: wasm32` optional dependency) cannot be installed here by either
 *     package manager and is reported as "platform-excluded".
 *
 * WHAT THIS DOES NOT REPORT
 * -------------------------
 *  - A package installed into a workspace directory (`scripts/typecheck/node_modules/typescript`)
 *    is part of the npm tree. It is counted. An earlier version of this script
 *    looked only at keys starting with `node_modules/`, so the workspace's own
 *    TypeScript pin was invisible on the npm side and `typescript` was reported
 *    as a version-set divergence that did not exist (review F-14).
 *  - A workspace member as a false "resolves only via bun": package-lock.json
 *    records it as `node_modules/<name>` with `link: true` and no `version`,
 *    and the member manifests are read from the `workspaces` patterns, so a
 *    member that both lockfiles describe is not reported as missing from npm.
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

// ─── Extract resolved package -> Map<version, location> from each lockfile ───

/** name -> Map<version, lockfileKey[]>: every copy of a version and where it lives. */
function recordVersion(index, name, version, key) {
  if (!index.has(name)) index.set(name, new Map());
  const versions = index.get(name);
  if (!versions.has(version)) versions.set(version, []);
  versions.get(version).push(key);
}

const bunVersions = new Map();
for (const [key, value] of Object.entries(bun.packages ?? {})) {
  if (key === '' || !Array.isArray(value) || typeof value[0] !== 'string') continue;
  // Identity strings look like "name@1.2.3" or "@scope/name@1.2.3".
  const at = value[0].lastIndexOf('@');
  if (at <= 0) continue;
  recordVersion(bunVersions, value[0].slice(0, at), value[0].slice(at + 1), key);
}

const npmVersions = new Map();
const npmLinked = new Set();
for (const [key, value] of Object.entries(npm.packages ?? {})) {
  // Every installed copy is keyed "<...>/node_modules/<name>". That includes
  // copies inside a workspace ("scripts/typecheck/node_modules/typescript"),
  // which the previous `key.startsWith('node_modules/')` test skipped — the
  // reason the workspace's own TypeScript pin was invisible on the npm side and
  // `typescript` was reported as a divergence that did not exist (F-14).
  // Keys without the marker are the root ("") and the workspace members.
  const marker = key.lastIndexOf('node_modules/');
  if (marker < 0) continue;
  const name = key.slice(marker + 'node_modules/'.length);
  // A workspace member is linked, not downloaded: `link: true`, no version.
  // It is still part of the npm tree.
  if (value?.link) {
    npmLinked.add(name);
    continue;
  }
  if (!value?.version) continue;
  // Nested paths ("node_modules/a/node_modules/b") describe a second copy of a
  // package; record it so the set comparison is honest about duplication.
  recordVersion(npmVersions, name, value.version, key);
}

// ─── 1/2. Every declared dependency must resolve in BOTH lockfiles ───────────

const declared = {
  ...(pkg.dependencies ?? {}),
  ...(pkg.devDependencies ?? {}),
  ...(pkg.optionalDependencies ?? {}),
};

// Workspace members are linked, not downloaded, and legitimately appear in only
// one lockfile. They are read from the `workspaces` patterns, not assumed. A
// pattern is either a directory ("scripts/typecheck") or a glob
// ("packages/*"). Listing the contents of a non-glob pattern — the previous
// behaviour — found no member manifest, so every workspace was reported as
// "resolves only via bun".
const workspacePatterns = Array.isArray(pkg.workspaces)
  ? pkg.workspaces
  : (pkg.workspaces?.packages ?? []);
const workspaceNames = new Set();
const workspaceDirs = new Map(); // name -> repo-relative directory

function addWorkspace(dir) {
  const manifest = path.join(dir, 'package.json');
  if (!fs.existsSync(manifest)) return;
  try {
    const w = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    if (!w.name) return;
    workspaceNames.add(w.name);
    workspaceDirs.set(w.name, path.relative(root, dir).split(path.sep).join('/'));
  } catch {
    /* an unreadable workspace manifest is a different problem */
  }
}

for (const raw of workspacePatterns) {
  const pattern = String(raw).replace(/\/+$/, '');
  if (pattern.endsWith('/*')) {
    const dir = path.join(root, pattern.slice(0, -2));
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) addWorkspace(path.join(dir, entry.name));
    }
  } else {
    addWorkspace(path.join(root, pattern));
  }
}

const missing = [];
for (const name of Object.keys(declared)) {
  if (workspaceNames.has(name)) continue;
  const inBun = bunVersions.has(name);
  const inNpm = npmVersions.has(name) || npmLinked.has(name);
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

// A workspace declared in package.json but absent from a lockfile is the same
// deploy-breaking case: `npm ci` refuses to run when the lockfile does not
// describe every workspace (the Dockerfile copies the member manifests for
// exactly that reason), and `bun install --frozen-lockfile` fails when bun.lock
// does not.
for (const [name, dir] of workspaceDirs) {
  const inNpm = npmLinked.has(name) || npm.packages?.[dir]?.name === name;
  const bunIdentity = bun.packages?.[name];
  const inBun =
    Object.hasOwn(bun.workspaces ?? {}, dir) ||
    (Array.isArray(bunIdentity) && String(bunIdentity[0]).endsWith(`@workspace:${dir}`));
  if (!inNpm || !inBun) {
    const where = [!inBun ? 'bun.lock' : null, !inNpm ? 'package-lock.json' : null]
      .filter(Boolean)
      .join(' + ');
    fail(`workspace "${name}" (${dir}) is missing from ${where}`);
  }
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

// The two trees that have to agree are the one CI tests (ubuntu-latest =
// linux-x64, from bun.lock) and the one the image ships (linux, x64 or arm64
// depending on the build host, from package-lock.json). A copy that can be
// installed on none of those platforms is in neither tree, so it is reported
// separately instead of as a divergence between the tested and shipped graph.
const TARGET_PLATFORMS = [
  ['linux', 'x64'],
  ['linux', 'arm64'],
];

const asList = (value) =>
  value === undefined || value === null ? [] : Array.isArray(value) ? value.map(String) : [String(value)];

/**
 * npm/bun `os` / `cpu` matching: an empty list allows everything, "any" allows
 * everything, "none" allows nothing, a "!x" entry excludes x, and otherwise
 * the value has to be listed.
 */
function fieldAllows(values, actual) {
  if (values.length === 0) return true;
  if (values.includes('any') || values.includes('*')) return true;
  if (values.includes('none')) return false;
  if (values.some((v) => v.startsWith('!') && v.slice(1) === actual)) return false;
  const positive = values.filter((v) => !v.startsWith('!'));
  return positive.length === 0 || positive.includes(actual);
}

function entryAllows(meta, os, arch) {
  const fields = meta && typeof meta === 'object' ? meta : {};
  return fieldAllows(asList(fields.os), os) && fieldAllows(asList(fields.cpu), arch);
}

// package-lock.json entries carry os/cpu directly; bun.lock entries are
// [identity, registry, meta, integrity].
const npmMeta = (entry) => entry;
const bunMeta = (entry) => (Array.isArray(entry) ? entry[2] : undefined);

/** The nearest key that is itself a package in `packages` (null at the top level). */
function nearestAncestor(key, packages) {
  for (let i = key.length - 1; i > 0; i--) {
    if (key[i] !== '/') continue;
    const candidate = key.slice(0, i);
    if (Object.hasOwn(packages, candidate)) return candidate;
  }
  return null;
}

/**
 * The entry that keeps the copy at `key` out of every target tree, or null
 * when the copy (and every package it is nested under) is installable on at
 * least one target platform.
 */
function blockerOf(key, packages, metaOf) {
  let cur = key;
  for (;;) {
    const meta = metaOf(packages[cur]);
    if (meta && !TARGET_PLATFORMS.some(([os, arch]) => entryAllows(meta, os, arch))) {
      const parts = [];
      if (asList(meta.os).length) parts.push(`os: ${asList(meta.os).join(' ')}`);
      if (asList(meta.cpu).length) parts.push(`cpu: ${asList(meta.cpu).join(' ')}`);
      return `${cur} (${parts.join(', ')})`;
    }
    const parent = nearestAncestor(cur, packages);
    if (!parent) return null;
    cur = parent;
  }
}

const fmt = (versions) => [...versions.keys()].sort().join(',');

/**
 * The blockers of a version set, or null when at least one copy of at least
 * one version is installable on a target platform. An empty set is vacuously
 * excluded and returns an empty list.
 */
function excluded(versions, packages, metaOf) {
  const found = new Set();
  for (const keys of versions.values()) {
    for (const key of keys) {
      const blocker = blockerOf(key, packages, metaOf);
      if (!blocker) return null;
      found.add(blocker);
    }
  }
  return [...found];
}

const onlyBun = [];
const onlyNpm = [];
const differing = [];
const platformExcluded = [];

for (const name of new Set([...bunVersions.keys(), ...npmVersions.keys()])) {
  if (workspaceNames.has(name)) continue;
  const b = bunVersions.get(name);
  const n = npmVersions.get(name);

  if (!b || !n) {
    // Present in one lockfile only. If every copy in that lockfile sits under a
    // package that cannot be installed on a target platform, neither tree has it.
    const [versions, packages, metaOf, list] = !b
      ? [n, npm.packages ?? {}, npmMeta, onlyNpm]
      : [b, bun.packages ?? {}, bunMeta, onlyBun];
    const why = excluded(versions, packages, metaOf);
    if (why) {
      platformExcluded.push({ name, npm: n ? fmt(n) : '—', bun: b ? fmt(b) : '—', why });
    } else {
      list.push(name);
    }
    continue;
  }

  const npmOnly = new Map([...n].filter(([version]) => !b.has(version)));
  const bunOnly = new Map([...b].filter(([version]) => !n.has(version)));
  if (npmOnly.size === 0 && bunOnly.size === 0) continue;

  // A differing version only matters if one tree can install it on a target
  // platform and the other has no copy of it at all.
  const npmWhy = excluded(npmOnly, npm.packages ?? {}, npmMeta);
  const bunWhy = excluded(bunOnly, bun.packages ?? {}, bunMeta);
  // (An empty side is vacuously excluded: `excluded` returns [] for it.)
  const entry = { name, npm: fmt(n), bun: fmt(b), why: [...(npmWhy ?? []), ...(bunWhy ?? [])] };
  if (npmWhy && bunWhy) {
    platformExcluded.push(entry);
  } else {
    differing.push(entry);
  }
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
if (platformExcluded.length > 0) {
  const targets = TARGET_PLATFORMS.map(([os, arch]) => `${os}-${arch}`).join(' or ');
  console.warn(
    `check-lockfiles: NOTE — ${platformExcluded.length} package(s) differ only by copies nested ` +
      `under platform-constrained packages. Those copies are not installable on ${targets}, so ` +
      `they are in neither the tested nor the shipped tree.`,
  );
  for (const d of platformExcluded.slice(0, verbose ? Infinity : 8)) {
    console.warn(`  - ${d.name}: npm{${d.npm}} bun{${d.bun}} — excluded by ${d.why.join('; ')}`);
  }
  if (!verbose && platformExcluded.length > 8) {
    console.warn(`  ... and ${platformExcluded.length - 8} more (run with --verbose)`);
  }
}

if (process.exitCode) {
  process.exit(1);
}

console.log(
  `check-lockfiles: OK — ${Object.keys(declared).length} declared dependencies resolve in both ` +
    `lockfiles (${bunVersions.size} bun / ${npmVersions.size} npm packages), ` +
    `${differing.length} version-set divergence(s), ` +
    `${platformExcluded.length} platform-excluded difference(s) reported above.`,
);
