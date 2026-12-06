// @vitest-environment node
/**
 * scripts/check-lockfiles.mjs decides whether the tree CI tests (bun.lock) and
 * the tree the image ships (package-lock.json) agree. Review F-14 was a false
 * report from this script: it reported six "version-set divergences" that did
 * not exist, because
 *
 *   - it read only package-lock.json keys starting with `node_modules/`, so a
 *     copy installed into a workspace (`tools/typecheck/node_modules/typescript`)
 *     was invisible on the npm side, and
 *   - it treated every nested copy as a divergence, including copies that exist
 *     only under a package no target platform can install (a `cpu: wasm32`
 *     optional dependency).
 *
 * These cases pin the corrected behaviour on synthetic lockfiles (so each rule
 * is exercised in isolation) and on the real repository. They also pin what must
 * NOT be weakened: a declared dependency missing from a lockfile, a workspace
 * a lockfile does not describe, and a root name mismatch are all hard failures.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const REPO = process.cwd();
const SCRIPT = join(REPO, 'scripts', 'check-lockfiles.mjs');

interface NpmLock {
  name: string;
  version: string;
  lockfileVersion: number;
  requires: boolean;
  packages: Record<string, Record<string, unknown>>;
}

interface BunLock {
  lockfileVersion: number;
  configVersion: number;
  workspaces: Record<string, unknown>;
  packages: Record<string, unknown[]>;
}

interface Fixture {
  dir: string;
  pkg: Record<string, unknown>;
  bun: BunLock;
  npm: NpmLock;
}

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function writeJson(file: string, value: unknown): void {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * A minimal two-lockfile project with the same shape as this repository: a root
 * package, one glob workspace, one directory workspace whose own TypeScript pin
 * differs from the root's, and a dependency resolved in both lockfiles.
 */
function makeFixture(mutate?: (f: Fixture) => void): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'check-lockfiles-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'packages', 'alpha'), { recursive: true });
  mkdirSync(join(dir, 'tools', 'typecheck'), { recursive: true });
  writeJson(join(dir, 'packages', 'alpha', 'package.json'), {
    name: 'fixture-alpha',
    version: '1.0.0',
    dependencies: { tslib: '^2.8.1' },
  });
  writeJson(join(dir, 'tools', 'typecheck', 'package.json'), {
    name: 'fixture-typecheck',
    private: true,
    devDependencies: { typescript: '7.0.2' },
  });

  const fixture: Fixture = {
    dir,
    pkg: {
      name: 'fixture-app',
      version: '1.0.0',
      workspaces: ['packages/*', 'tools/typecheck'],
      dependencies: { 'left-pad': '^1.3.0' },
      devDependencies: { typescript: '5.9.3' },
    },
    bun: {
      lockfileVersion: 1,
      configVersion: 0,
      workspaces: {
        '': {
          name: 'fixture-app',
          dependencies: { 'left-pad': '^1.3.0' },
          devDependencies: { typescript: '5.9.3' },
        },
        'packages/alpha': { name: 'fixture-alpha', dependencies: { tslib: '^2.8.1' } },
        'tools/typecheck': { name: 'fixture-typecheck', devDependencies: { typescript: '7.0.2' } },
      },
      packages: {
        'left-pad': ['left-pad@1.3.0', '', {}, 'sha512-left'],
        typescript: ['typescript@5.9.3', '', {}, 'sha512-ts5'],
        tslib: ['tslib@2.8.1', '', {}, 'sha512-tslib'],
        'fixture-alpha': ['fixture-alpha@workspace:packages/alpha'],
        'fixture-typecheck': ['fixture-typecheck@workspace:tools/typecheck'],
        'fixture-typecheck/typescript': ['typescript@7.0.2', '', {}, 'sha512-ts7'],
      },
    },
    npm: {
      name: 'fixture-app',
      version: '1.0.0',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': {
          name: 'fixture-app',
          version: '1.0.0',
          workspaces: ['packages/*', 'tools/typecheck'],
          dependencies: { 'left-pad': '^1.3.0' },
          devDependencies: { typescript: '5.9.3' },
        },
        'node_modules/left-pad': {
          version: '1.3.0',
          resolved: 'https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz',
          integrity: 'sha512-left',
        },
        'node_modules/typescript': { version: '5.9.3', dev: true, integrity: 'sha512-ts5' },
        'node_modules/tslib': { version: '2.8.1', integrity: 'sha512-tslib' },
        'node_modules/fixture-alpha': { resolved: 'packages/alpha', link: true },
        'node_modules/fixture-typecheck': { resolved: 'tools/typecheck', link: true },
        'packages/alpha': { name: 'fixture-alpha', version: '1.0.0', dependencies: { tslib: '^2.8.1' } },
        'tools/typecheck': { name: 'fixture-typecheck', devDependencies: { typescript: '7.0.2' } },
        'tools/typecheck/node_modules/typescript': { version: '7.0.2', dev: true, integrity: 'sha512-ts7' },
      },
    },
  };

  mutate?.(fixture);
  writeJson(join(dir, 'package.json'), fixture.pkg);
  writeJson(join(dir, 'bun.lock'), fixture.bun);
  writeJson(join(dir, 'package-lock.json'), fixture.npm);
  return fixture;
}

/** Run the real script; warnings and notes go to stderr, the summary to stdout. */
function run(dir: string): { status: number; output: string } {
  const res = spawnSync(process.execPath, [SCRIPT, '--verbose'], { cwd: dir, encoding: 'utf8' });
  return { status: res.status ?? 1, output: `${res.stdout ?? ''}${res.stderr ?? ''}` };
}

describe('check-lockfiles: agreement between bun.lock and package-lock.json', () => {
  it('reports no divergence when a workspace pins its own version of a dependency in both lockfiles', () => {
    // The F-14 shape: typescript 5.9.3 at the root and 7.0.2 inside the
    // workspace, in both lockfiles. The npm copy lives at
    // `tools/typecheck/node_modules/typescript`.
    const { dir } = makeFixture();
    const { status, output } = run(dir);

    expect(status).toBe(0);
    expect(output).toContain('0 version-set divergence(s), 0 platform-excluded difference(s)');
    expect(output).not.toContain('WARNING');
    expect(output).not.toContain('typescript:');
  });

  it('does report the divergence when the workspace copy is missing from package-lock.json', () => {
    // Proves the previous case is clean because the workspace-scoped key is
    // read, not because the comparison was weakened.
    const { dir } = makeFixture((f) => {
      delete f.npm.packages['tools/typecheck/node_modules/typescript'];
    });
    const { status, output } = run(dir);

    expect(status).toBe(0);
    expect(output).toContain('1 package(s) resolve to different version sets');
    expect(output).toContain('typescript: npm{5.9.3} bun{5.9.3,7.0.2}');
  });

  it('does not report a workspace that both lockfiles describe as "resolves only via bun"', () => {
    const { dir } = makeFixture();
    const { output } = run(dir);

    expect(output).not.toContain('resolve only via bun');
    expect(output).not.toContain('resolve only via npm');
    expect(output).not.toContain('fixture-alpha');
    expect(output).not.toContain('fixture-typecheck');
  });

  it('still warns about a package that only bun.lock resolves', () => {
    const { dir } = makeFixture((f) => {
      f.bun.packages['only-in-bun'] = ['only-in-bun@1.0.0', '', {}, 'sha512-extra'];
    });
    const { status, output } = run(dir);

    expect(status).toBe(0);
    expect(output).toContain('1 package(s) resolve only via bun');
    expect(output).toContain('only-in-bun');
  });

  it('reports a version that both trees can install as a divergence', () => {
    const { dir } = makeFixture((f) => {
      (f.npm.packages['node_modules/left-pad'] as { version: string }).version = '1.2.0';
    });
    const { status, output } = run(dir);

    expect(status).toBe(0);
    expect(output).toContain('1 package(s) resolve to different version sets');
    expect(output).toContain('left-pad: npm{1.2.0} bun{1.3.0}');
  });

  it('reports a nested copy under an unconstrained package as a divergence', () => {
    const { dir } = makeFixture((f) => {
      f.npm.packages['node_modules/left-pad/node_modules/tslib'] = { version: '2.7.0' };
    });
    const { status, output } = run(dir);

    expect(status).toBe(0);
    expect(output).toContain('1 package(s) resolve to different version sets');
    expect(output).toContain('tslib: npm{2.7.0,2.8.1} bun{2.8.1}');
  });

  it('reports a nested copy under a linux-only package as a divergence', () => {
    const { dir } = makeFixture((f) => {
      f.npm.packages['node_modules/linux-only'] = { version: '1.0.0', os: ['linux'], optional: true };
      f.npm.packages['node_modules/linux-only/node_modules/tslib'] = { version: '2.7.0', optional: true };
    });
    const { status, output } = run(dir);

    expect(status).toBe(0);
    expect(output).toContain('1 package(s) resolve to different version sets');
    expect(output).toContain('tslib: npm{2.7.0,2.8.1} bun{2.8.1}');
  });

  it('classifies a copy nested under a wasm32-only package as platform-excluded', () => {
    const { dir } = makeFixture((f) => {
      f.npm.packages['node_modules/wasm-only'] = { version: '1.0.0', cpu: ['wasm32'], optional: true };
      f.npm.packages['node_modules/wasm-only/node_modules/tslib'] = { version: '2.7.0', optional: true };
    });
    const { status, output } = run(dir);

    expect(status).toBe(0);
    expect(output).not.toContain('WARNING');
    expect(output).toContain('0 version-set divergence(s), 2 platform-excluded difference(s)');
    expect(output).toContain(
      'tslib: npm{2.7.0,2.8.1} bun{2.8.1} — excluded by node_modules/wasm-only (cpu: wasm32)',
    );
    // The wasm-only package itself exists in one lockfile only, and is excluded too.
    expect(output).toContain('wasm-only: npm{1.0.0} bun{—} — excluded by node_modules/wasm-only (cpu: wasm32)');
  });

  it('classifies a copy nested under an os-negated package as platform-excluded', () => {
    const { dir } = makeFixture((f) => {
      f.npm.packages['node_modules/not-linux'] = { version: '1.0.0', os: ['!linux'], optional: true };
      f.npm.packages['node_modules/not-linux/node_modules/tslib'] = { version: '2.7.0', optional: true };
    });
    const { status, output } = run(dir);

    expect(status).toBe(0);
    expect(output).not.toContain('WARNING');
    expect(output).toContain('tslib: npm{2.7.0,2.8.1} bun{2.8.1} — excluded by node_modules/not-linux (os: !linux)');
  });

  it('classifies a bun-only nested copy under a bun "cpu: none" package as platform-excluded', () => {
    const { dir } = makeFixture((f) => {
      f.bun.packages['wasm-only'] = ['wasm-only@1.0.0', '', { cpu: 'none' }, 'sha512-wasm'];
      f.bun.packages['wasm-only/tslib'] = ['tslib@2.7.0', '', {}, 'sha512-tslib27'];
    });
    const { status, output } = run(dir);

    expect(status).toBe(0);
    expect(output).not.toContain('WARNING');
    expect(output).toContain('tslib: npm{2.8.1} bun{2.7.0,2.8.1} — excluded by wasm-only (cpu: none)');
  });

  it('hard-fails when a declared dependency is missing from package-lock.json', () => {
    const { dir } = makeFixture((f) => {
      delete f.npm.packages['node_modules/left-pad'];
    });
    const { status, output } = run(dir);

    expect(status).toBe(1);
    expect(output).toContain('left-pad is missing from package-lock.json');
  });

  it('hard-fails when a declared dependency is missing from bun.lock', () => {
    const { dir } = makeFixture((f) => {
      delete f.bun.packages['left-pad'];
    });
    const { status, output } = run(dir);

    expect(status).toBe(1);
    expect(output).toContain('left-pad is missing from bun.lock');
  });

  it('hard-fails when a workspace is not described by package-lock.json', () => {
    const { dir } = makeFixture((f) => {
      delete f.npm.packages['node_modules/fixture-alpha'];
      delete f.npm.packages['packages/alpha'];
    });
    const { status, output } = run(dir);

    expect(status).toBe(1);
    expect(output).toContain('workspace "fixture-alpha" (packages/alpha) is missing from package-lock.json');
  });

  it('hard-fails when a workspace is not described by bun.lock', () => {
    const { dir } = makeFixture((f) => {
      delete f.bun.packages['fixture-typecheck'];
      delete f.bun.workspaces['tools/typecheck'];
    });
    const { status, output } = run(dir);

    expect(status).toBe(1);
    expect(output).toContain('workspace "fixture-typecheck" (tools/typecheck) is missing from bun.lock');
  });

  it('hard-fails when the lockfiles describe a different root package', () => {
    const { dir } = makeFixture((f) => {
      (f.npm.packages[''] as { name: string }).name = 'other-app';
    });
    const { status, output } = run(dir);

    expect(status).toBe(1);
    expect(output).toContain('package-lock.json describes "other-app" but package.json is "fixture-app"');
  });
});

describe('check-lockfiles: this repository', () => {
  it('reports agreement, with the wasm32-only nested copies classified rather than counted as divergence', () => {
    const { status, output } = run(REPO);

    expect(status).toBe(0);
    expect(output).toContain('0 version-set divergence(s), 5 platform-excluded difference(s)');
    expect(output).not.toContain('WARNING');
    expect(output).not.toContain('typescript:');
    // The five are the copies under the wasm32-only Tailwind oxide build.
    for (const name of [
      '@emnapi/core',
      '@emnapi/runtime',
      '@emnapi/wasi-threads',
      '@napi-rs/wasm-runtime',
      '@tybys/wasm-util',
    ]) {
      expect(output).toContain(`${name}: npm{`);
    }
    expect(output).toContain('excluded by node_modules/@tailwindcss/oxide-wasm32-wasi (cpu: wasm32)');
  });
});
