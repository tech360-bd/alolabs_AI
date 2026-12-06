// @vitest-environment node
/**
 * scripts/ci-bun-audit.sh is the step that runs `bun audit` for
 * .github/workflows/security-scan.yml. The workflow used to run
 *
 *     bun audit --audit-level=critical 2>&1 | tee audit-results.txt
 *
 * whose exit status is `tee`'s, so a critical advisory left the job green
 * (review F-08 / G-08). These cases execute the real script with a stub `bun`
 * on PATH whose exit status and output are controlled, so "a non-zero audit
 * exits non-zero" is tested rather than asserted in prose. They also pin the
 * conditions under which the script must refuse to report a clean audit.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const REPO = process.cwd();
const SCRIPT = join(REPO, 'scripts', 'ci-bun-audit.sh');

const BUN_LOCK = `${JSON.stringify(
  {
    lockfileVersion: 1,
    configVersion: 0,
    workspaces: { '': { name: 'fixture' } },
    packages: { 'left-pad': ['left-pad@1.3.0', '', {}, 'sha512-x'] },
  },
  null,
  2,
)}\n`;

/** What the real bun 1.3.4 writes to stderr on every `bun audit` run. */
const BANNER = '\u001b[0m\u001b[1mbun audit \u001b[0m\u001b[2mv1.3.4 (test)\u001b[0m\n';

const FINDINGS =
  'cross-spawn  >=7.0.0 <7.1.0\n' +
  '  eslint → cross-spawn\n' +
  '  critical: cross-spawn: Command injection on Windows - https://github.com/advisories/GHSA-ghv9-86vm-4v8m\n' +
  '\n' +
  '1 vulnerabilities (1 critical)\n';

const STUB_BUN = `#!/usr/bin/env bash
printf '%s\\n' "$@" > "\${STUB_BUN_ARGV_FILE}"
printf '%s\\n' "\${PWD}" > "\${STUB_BUN_CWD_FILE}"
[[ -n "\${STUB_BUN_STDOUT:-}" ]] && printf '%s' "\${STUB_BUN_STDOUT}"
[[ -n "\${STUB_BUN_STDERR:-}" ]] && printf '%s' "\${STUB_BUN_STDERR}" >&2
exit "\${STUB_BUN_EXIT:-0}"
`;

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

interface ProjectOptions {
  /** bun.lock contents; null writes no lockfile. */
  lockfile?: string | null;
  /** false leaves `bun` off PATH. */
  withBun?: boolean;
}

interface Project {
  dir: string;
  bin: string;
  argvFile: string;
  cwdFile: string;
}

function makeProject(options: ProjectOptions = {}): Project {
  const dir = mkdtempSync(join(tmpdir(), 'ci-bun-audit-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'scripts'));
  copyFileSync(SCRIPT, join(dir, 'scripts', 'ci-bun-audit.sh'));
  chmodSync(join(dir, 'scripts', 'ci-bun-audit.sh'), 0o755);

  const lockfile = options.lockfile === undefined ? BUN_LOCK : options.lockfile;
  if (lockfile !== null) writeFileSync(join(dir, 'bun.lock'), lockfile);

  const bin = join(dir, 'stub-bin');
  mkdirSync(bin);
  if (options.withBun !== false) {
    writeFileSync(join(bin, 'bun'), STUB_BUN);
    chmodSync(join(bin, 'bun'), 0o755);
  }
  return { dir, bin, argvFile: join(dir, 'argv.txt'), cwdFile: join(dir, 'cwd.txt') };
}

interface RunOptions {
  cwd?: string;
  exit?: number;
  stdout?: string;
  stderr?: string;
  env?: Record<string, string>;
}

function runAudit(project: Project, options: RunOptions = {}) {
  const res = spawnSync('bash', [join(project.dir, 'scripts', 'ci-bun-audit.sh')], {
    cwd: options.cwd ?? project.dir,
    encoding: 'utf8',
    env: {
      PATH: `${project.bin}:/usr/bin:/bin`,
      HOME: process.env.HOME ?? '/tmp',
      // vitest's types make NODE_ENV a required member of ProcessEnv.
      NODE_ENV: process.env.NODE_ENV ?? 'test',
      STUB_BUN_ARGV_FILE: project.argvFile,
      STUB_BUN_CWD_FILE: project.cwdFile,
      STUB_BUN_EXIT: String(options.exit ?? 0),
      STUB_BUN_STDOUT: options.stdout ?? '',
      STUB_BUN_STDERR: options.stderr ?? '',
      ...(options.env ?? {}),
    },
  });
  return { status: res.status ?? -1, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

describe('scripts/ci-bun-audit.sh (executed with a stub bun)', () => {
  it('fails with the audit exit status when the audit reports a critical advisory', () => {
    const project = makeProject();
    const { status, stdout, stderr } = runAudit(project, { exit: 1, stdout: FINDINGS, stderr: BANNER });

    expect(status).toBe(1);
    expect(stdout).toContain('1 vulnerabilities (1 critical)');
    expect(stderr).toContain('bun audit exited 1');
    expect(stdout).not.toContain('no advisories');
    // The report is written even for a failed audit, so the artifact has the findings.
    const report = readFileSync(join(project.dir, 'audit-results.txt'), 'utf8');
    expect(report).toContain('1 vulnerabilities (1 critical)');
    expect(report).toContain('bun audit');
  });

  it('propagates the audit exit status unchanged', () => {
    const project = makeProject();
    const { status } = runAudit(project, { exit: 3, stdout: 'error: audit request failed\n', stderr: BANNER });

    expect(status).toBe(3);
  });

  it('passes when the audit exits 0 and writes its report', () => {
    const project = makeProject();
    const { status, stdout } = runAudit(project, { exit: 0, stderr: BANNER });

    expect(status).toBe(0);
    expect(stdout).toContain('bun audit exited 0');
    expect(readFileSync(join(project.dir, 'audit-results.txt'), 'utf8')).toContain('bun audit');
  });

  it('audits at the critical level by default', () => {
    const project = makeProject();
    runAudit(project, { exit: 0, stderr: BANNER });

    expect(readFileSync(project.argvFile, 'utf8')).toBe('audit\n--audit-level=critical\n');
  });

  it('passes a configured audit level through to bun', () => {
    const project = makeProject();
    const { status } = runAudit(project, { exit: 0, stderr: BANNER, env: { BUN_AUDIT_LEVEL: 'high' } });

    expect(status).toBe(0);
    expect(readFileSync(project.argvFile, 'utf8')).toBe('audit\n--audit-level=high\n');
  });

  it('writes the report to BUN_AUDIT_RESULTS when set', () => {
    const project = makeProject();
    const { status } = runAudit(project, { exit: 0, stderr: BANNER, env: { BUN_AUDIT_RESULTS: 'custom-report.txt' } });

    expect(status).toBe(0);
    expect(existsSync(join(project.dir, 'custom-report.txt'))).toBe(true);
    expect(existsSync(join(project.dir, 'audit-results.txt'))).toBe(false);
  });

  it('treats an empty report as a failed audit, not a clean one', () => {
    const project = makeProject();
    const { status, stdout, stderr } = runAudit(project, { exit: 0, stdout: '', stderr: '' });

    expect(status).toBe(2);
    expect(stderr).toContain('wrote no report');
    expect(stdout).not.toContain('no advisories');
  });

  it('treats a report without the audit banner as a failed audit', () => {
    const project = makeProject();
    const { status, stderr } = runAudit(project, { exit: 0, stdout: 'audit skipped\n', stderr: '' });

    expect(status).toBe(2);
    expect(stderr).toContain('does not contain the bun audit banner');
  });

  it('refuses to run, and does not invoke bun, when bun.lock is missing', () => {
    const project = makeProject({ lockfile: null });
    const { status, stderr } = runAudit(project, { exit: 0, stderr: BANNER });

    expect(status).toBe(2);
    expect(stderr).toContain("lockfile 'bun.lock' not found");
    expect(existsSync(project.argvFile)).toBe(false);
  });

  it('refuses to run when bun.lock is not a bun lockfile', () => {
    const project = makeProject({ lockfile: '{"name":"fixture","version":"1.0.0"}\n' });
    const { status, stderr } = runAudit(project, { exit: 0, stderr: BANNER });

    expect(status).toBe(2);
    expect(stderr).toContain('is not a bun lockfile');
    expect(existsSync(project.argvFile)).toBe(false);
  });

  it('refuses to run when bun is not on PATH', () => {
    const project = makeProject({ withBun: false });
    const { status, stderr } = runAudit(project);

    expect(status).toBe(2);
    expect(stderr).toContain('bun is not on PATH');
  });

  it('audits the repository root when invoked from a subdirectory', () => {
    const project = makeProject();
    const { status } = runAudit(project, { cwd: join(project.dir, 'scripts'), exit: 0, stderr: BANNER });

    expect(status).toBe(0);
    expect(readFileSync(project.cwdFile, 'utf8').trim()).toBe(project.dir);
    expect(existsSync(join(project.dir, 'audit-results.txt'))).toBe(true);
  });
});

describe('the pipeline form this script replaces', () => {
  it('reported success for a failing audit, which is why the step now calls the script', () => {
    const project = makeProject();
    const env = {
      PATH: `${project.bin}:/usr/bin:/bin`,
      NODE_ENV: process.env.NODE_ENV ?? 'test',
      STUB_BUN_ARGV_FILE: project.argvFile,
      STUB_BUN_CWD_FILE: project.cwdFile,
      STUB_BUN_EXIT: '1',
      STUB_BUN_STDOUT: FINDINGS,
      STUB_BUN_STDERR: BANNER,
    };

    // GitHub Actions runs `run:` blocks with `bash -e`; a pipeline still
    // returns its last command's status.
    const old = spawnSync('bash', ['-e', '-c', 'bun audit --audit-level=critical 2>&1 | tee audit-results.txt'], {
      cwd: project.dir,
      encoding: 'utf8',
      env,
    });
    expect(old.status).toBe(0);
    expect(old.stdout).toContain('1 vulnerabilities (1 critical)');

    const current = runAudit(project, { exit: 1, stdout: FINDINGS, stderr: BANNER });
    expect(current.status).toBe(1);
  });
});

interface WorkflowStep {
  name?: string;
  run?: string;
  uses?: string;
  if?: string;
  'continue-on-error'?: boolean;
}

interface WorkflowJob {
  name?: string;
  steps?: WorkflowStep[];
  'continue-on-error'?: boolean;
}

describe('.github/workflows/security-scan.yml wiring', () => {
  const yaml = createRequire(import.meta.url)('js-yaml') as { load: (text: string) => unknown };
  const workflow = yaml.load(readFileSync(join(REPO, '.github', 'workflows', 'security-scan.yml'), 'utf8')) as {
    jobs?: Record<string, WorkflowJob>;
  };
  const job = workflow.jobs?.audit;
  const steps = job?.steps ?? [];
  const auditIndex = steps.findIndex((s) => typeof s.run === 'string' && /ci-bun-audit\.sh/.test(s.run));
  const installIndex = steps.findIndex((s) => typeof s.run === 'string' && /bun install --frozen-lockfile/.test(s.run));

  it('runs the audit through the script, without continue-on-error on the step or the job', () => {
    expect(auditIndex).toBeGreaterThanOrEqual(0);
    expect(steps[auditIndex].run).toBe('bash scripts/ci-bun-audit.sh');
    expect(steps[auditIndex]['continue-on-error']).toBeUndefined();
    expect(job?.['continue-on-error']).toBeUndefined();
  });

  it('installs from bun.lock before auditing, so the audited lockfile is the installed one', () => {
    expect(installIndex).toBeGreaterThanOrEqual(0);
    expect(installIndex).toBeLessThan(auditIndex);
  });

  it('publishes the report after the audit even when the audit failed', () => {
    const publishIndex = steps.findIndex((s) => typeof s.uses === 'string' && s.uses.startsWith('actions/upload-artifact@'));
    expect(publishIndex).toBeGreaterThan(auditIndex);
    expect(steps[publishIndex].if).toBe('always()');
  });

  it('contains no raw bun audit invocation that could bypass the script', () => {
    for (const step of steps) {
      expect(step.run ?? '').not.toMatch(/\bbun\s+audit\b/);
    }
  });
});
