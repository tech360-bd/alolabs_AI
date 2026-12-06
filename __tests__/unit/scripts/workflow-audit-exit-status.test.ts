// @vitest-environment node
/**
 * scripts/validate-workflows.mjs (run in CI as `bun run lint:workflows`) must
 * reject any workflow whose dependency audit cannot fail its job.
 *
 * The defect this guards against was real: security-scan.yml ran
 * `bun audit --audit-level=critical 2>&1 | tee audit-results.txt`, the step
 * reported tee's exit status, and a critical advisory left the workflow green.
 * Each case below runs the real validator against a copy of the real workflows
 * with one mutation applied, so the rule is tested end to end instead of being
 * asserted about the validator's source.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const REPO = process.cwd();
const VALIDATOR = join(REPO, 'scripts', 'validate-workflows.mjs');
const WORKFLOWS = join(REPO, '.github', 'workflows');

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

type Mutate = (file: string, text: string) => string;

/** Replace `from` with `to` in one workflow file; fail loudly if it is not there. */
function edit(file: string, from: string, to: string): Mutate {
  return (name, text) => {
    if (name !== file) return text;
    if (!text.includes(from)) throw new Error(`${file}: fixture no longer contains ${JSON.stringify(from)}`);
    return text.replace(from, to);
  };
}

function runValidator(mutate?: Mutate): { status: number; output: string } {
  const dir = mkdtempSync(join(tmpdir(), 'workflow-audit-guard-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'scripts'));
  mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
  copyFileSync(VALIDATOR, join(dir, 'scripts', 'validate-workflows.mjs'));
  // The validator loads js-yaml relative to its own location.
  symlinkSync(join(REPO, 'node_modules'), join(dir, 'node_modules'), 'dir');
  for (const name of readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f))) {
    const text = readFileSync(join(WORKFLOWS, name), 'utf8');
    writeFileSync(join(dir, '.github', 'workflows', name), mutate ? mutate(name, text) : text);
  }
  const res = spawnSync(process.execPath, [join(dir, 'scripts', 'validate-workflows.mjs')], {
    cwd: dir,
    encoding: 'utf8',
  });
  return { status: res.status ?? -1, output: `${res.stdout ?? ''}${res.stderr ?? ''}` };
}

const AUDIT_STEP = '        run: bash scripts/ci-bun-audit.sh';
const SCAN = 'security-scan.yml';
const SECURITY = 'security.yml';

describe('validate-workflows: a dependency audit must be able to fail its job', () => {
  it('accepts the repository workflows as they are', () => {
    const { status, output } = runValidator();

    expect(status).toBe(0);
    expect(output).toContain('All 14 workflows valid');
  });

  it('rejects the pipeline that hid a failing audit (pipe without pipefail)', () => {
    const { status, output } = runValidator(
      edit(SCAN, AUDIT_STEP, '        run: bun audit --audit-level=critical 2>&1 | tee audit-results.txt'),
    );

    expect(status).toBe(1);
    expect(output).toContain(`FAIL  ${SCAN}`);
    expect(output).toContain('the audit command is piped and this step does not enable `pipefail`');
  });

  it('rejects piping the audit wrapper script without pipefail', () => {
    const { status, output } = runValidator(
      edit(SCAN, AUDIT_STEP, '        run: bash scripts/ci-bun-audit.sh | tee audit-results.txt'),
    );

    expect(status).toBe(1);
    expect(output).toContain('the audit command is piped and this step does not enable `pipefail`');
  });

  it('accepts a piped audit when the same step enables pipefail', () => {
    const { status, output } = runValidator(
      edit(
        SCAN,
        AUDIT_STEP,
        '        run: |\n' +
          '          set -euo pipefail\n' +
          '          bun audit --audit-level=critical 2>&1 | tee audit-results.txt',
      ),
    );

    expect(status).toBe(0);
    expect(output).toContain('All 14 workflows valid');
  });

  it('does not accept pipefail from a different step', () => {
    const { status, output } = runValidator((name, text) => {
      if (name !== SCAN) return text;
      const withOtherStep = text.replace(
        AUDIT_STEP,
        '        run: |\n' +
          '          set -o pipefail\n' +
          '          echo unrelated\n' +
          '      - name: Run bun audit\n' +
          '        run: bun audit --audit-level=critical 2>&1 | tee audit-results.txt',
      );
      if (withOtherStep === text) throw new Error('fixture no longer contains the audit step');
      return withOtherStep;
    });

    expect(status).toBe(1);
    expect(output).toContain('the audit command is piped and this step does not enable `pipefail`');
  });

  it('rejects a `|| true` fallback', () => {
    const { status, output } = runValidator(edit(SCAN, AUDIT_STEP, '        run: bash scripts/ci-bun-audit.sh || true'));

    expect(status).toBe(1);
    expect(output).toContain('the audit command has a `||` fallback');
  });

  it('rejects a fallback that prints a message and exits 0', () => {
    const { status, output } = runValidator(
      edit(SCAN, AUDIT_STEP, '        run: bun audit --audit-level=critical || echo "audit unavailable"'),
    );

    expect(status).toBe(1);
    expect(output).toContain('the audit command has a `||` fallback');
  });

  it('rejects another command after the audit on the same line', () => {
    const { status, output } = runValidator(
      edit(SCAN, AUDIT_STEP, '        run: bun audit --audit-level=critical; echo done'),
    );

    expect(status).toBe(1);
    expect(output).toContain('another command follows the audit on the same line');
  });

  it('rejects a backgrounded audit', () => {
    const { status, output } = runValidator(edit(SCAN, AUDIT_STEP, '        run: bun audit --audit-level=critical &'));

    expect(status).toBe(1);
    expect(output).toContain('the audit command is backgrounded with `&`');
  });

  it('rejects a non-negated if condition, which reports success when the audit fails', () => {
    const { status, output } = runValidator(
      edit(
        SCAN,
        AUDIT_STEP,
        '        run: |\n          if bun audit --audit-level=critical; then echo clean; fi',
      ),
    );

    expect(status).toBe(1);
    expect(output).toContain('the audit is a non-negated `if`/`while` condition');
  });

  it('accepts a negated if condition that exits 1', () => {
    const { status } = runValidator(
      edit(
        SCAN,
        AUDIT_STEP,
        '        run: |\n          if ! bun audit --audit-level=critical; then exit 1; fi',
      ),
    );

    expect(status).toBe(0);
  });

  it('accepts an audit followed by &&, whose status is still the audit status when it fails', () => {
    const { status } = runValidator(
      edit(SCAN, AUDIT_STEP, '        run: bun audit --audit-level=critical && echo clean'),
    );

    expect(status).toBe(0);
  });

  it('rejects continue-on-error on the audit step', () => {
    const { status, output } = runValidator(
      edit(SCAN, AUDIT_STEP, '        continue-on-error: true\n        run: bash scripts/ci-bun-audit.sh'),
    );

    expect(status).toBe(1);
    expect(output).toContain('continue-on-error: true lets a failed dependency audit leave the job green');
  });

  it('rejects continue-on-error on the audit job', () => {
    const { status, output } = runValidator(
      edit(SCAN, '    timeout-minutes: 20', '    timeout-minutes: 20\n    continue-on-error: true'),
    );

    expect(status).toBe(1);
    expect(output).toContain('continue-on-error: true lets a failed dependency audit leave the workflow green');
  });

  it('applies the same rules to the other audit job (security.yml)', () => {
    const { status, output } = runValidator(
      edit(
        SECURITY,
        '        run: bun audit --audit-level=critical',
        '        run: bun audit --audit-level=critical || true',
      ),
    );

    expect(status).toBe(1);
    expect(output).toContain(`FAIL  ${SECURITY}`);
    expect(output).toContain('the audit command has a `||` fallback');
  });

  it('does not mistake `bun run audit:routes` for a dependency audit', () => {
    const { status } = runValidator(edit(SCAN, AUDIT_STEP, '        run: bun run audit:routes || true'));

    expect(status).toBe(0);
  });
});
