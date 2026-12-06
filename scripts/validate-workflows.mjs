#!/usr/bin/env node
/**
 * Workflow linter for .github/workflows.
 *
 * Encodes the rules that are easy to get wrong by hand and expensive to
 * discover in a failed run:
 *
 *   1. Every third-party and first-party action is pinned to a full 40-char
 *      commit SHA rather than a moving tag, so a compromised upstream tag
 *      cannot change what this repository executes.
 *      https://docs.github.com/en/actions/reference/security/secure-use
 *   2. Context availability. `secrets` is NOT usable in `jobs.<job_id>.if`,
 *      and `steps` is not usable in `jobs.<job_id>.strategy`. Referencing a
 *      context outside its allowed keys makes the workflow fail to run at all.
 *      https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#context-availability
 *   3. Least privilege: a top-level `permissions:` block.
 *   4. Every job has `timeout-minutes`, so a hung runner cannot burn the
 *      6-hour default at full price (10x on macOS).
 *   5. A dependency audit must be able to fail its job. A shell pipeline
 *      returns the status of its LAST command, so `bun audit ... | tee file`
 *      reported tee's 0 and a critical advisory left the workflow green
 *      (security-scan.yml, review F-08 / G-08). The same class of defect
 *      includes a `||` fallback, another command after `;`, a background `&`,
 *      and `continue-on-error` on the step or the job.
 *
 * Exit code 1 on any finding, so it can gate CI.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const yaml = createRequire(import.meta.url)('js-yaml');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workflowsDir = path.join(root, '.github/workflows');
const SHA = /^[0-9a-f]{40}$/;

/** Contexts allowed per workflow key, from the official context-availability table. */
const ALLOWED = {
  'concurrency': ['github', 'inputs', 'vars'],
  'env': ['github', 'secrets', 'inputs', 'vars'],
  'jobs.*.if': ['github', 'needs', 'vars', 'inputs'],
  'jobs.*.runs-on': ['github', 'needs', 'strategy', 'matrix', 'vars', 'inputs'],
  'jobs.*.timeout-minutes': ['github', 'needs', 'strategy', 'matrix', 'vars', 'inputs'],
  'jobs.*.env': ['github', 'needs', 'strategy', 'matrix', 'vars', 'secrets', 'inputs'],
  'jobs.*.strategy': ['github', 'needs', 'vars', 'inputs'],
  'jobs.*.services': ['github', 'needs', 'strategy', 'matrix', 'vars', 'inputs'],
  'jobs.*.services.env': ['github', 'needs', 'strategy', 'matrix', 'job', 'runner', 'env', 'vars', 'secrets', 'inputs'],
  'jobs.*.services.credentials': ['github', 'needs', 'strategy', 'matrix', 'env', 'vars', 'secrets', 'inputs'],
  'jobs.*.container': ['github', 'needs', 'strategy', 'matrix', 'vars', 'inputs'],
  'jobs.*.container.env': ['github', 'needs', 'strategy', 'matrix', 'job', 'runner', 'env', 'vars', 'secrets', 'inputs'],
  'jobs.*.outputs': ['github', 'needs', 'strategy', 'matrix', 'job', 'runner', 'env', 'vars', 'secrets', 'steps', 'inputs'],
  'jobs.*.steps.if': ['github', 'needs', 'strategy', 'matrix', 'job', 'runner', 'env', 'vars', 'steps', 'inputs'],
  'jobs.*.steps.env': ['github', 'needs', 'strategy', 'matrix', 'job', 'runner', 'env', 'vars', 'secrets', 'steps', 'inputs'],
  'jobs.*.steps.with': ['github', 'needs', 'strategy', 'matrix', 'job', 'runner', 'env', 'vars', 'secrets', 'steps', 'inputs'],
  'jobs.*.steps.run': ['github', 'needs', 'strategy', 'matrix', 'job', 'runner', 'env', 'vars', 'secrets', 'steps', 'inputs'],
  'jobs.*.steps.name': ['github', 'needs', 'strategy', 'matrix', 'job', 'runner', 'env', 'vars', 'secrets', 'steps', 'inputs'],
};

const CONTEXT_NAMES = new Set(Object.values(ALLOWED).flat());

/** Extract `${{ ... }}` bodies; `if:` values may also be bare expressions. */
function expressions(value, { bareIsExpression = false } = {}) {
  if (typeof value !== 'string') return [];
  const out = [];
  for (const m of value.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) out.push(m[1]);
  if (!out.length && bareIsExpression && /[=!<>]=|&&|\|\|/.test(value)) out.push(value);
  return out;
}

function contextsIn(expr) {
  const found = new Set();
  for (const m of expr.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\.|\[)/g)) {
    if (CONTEXT_NAMES.has(m[1])) found.add(m[1]);
  }
  return found;
}

function checkContexts(problems, key, value, where, { bareIsExpression = false } = {}) {
  const allowed = ALLOWED[key];
  if (!allowed) return;
  for (const expr of expressions(value, { bareIsExpression })) {
    for (const ctx of contextsIn(expr)) {
      if (!allowed.includes(ctx)) {
        problems.push(
          `${where}: \`${ctx}\` is not available in \`${key}\` ` +
            `(allowed: ${allowed.join(', ')}) — expression: ` +
            '${{' + expr.trim() + '}}',
        );
      }
    }
  }
}

// ─── Rule 5: a dependency audit must be able to fail its job ─────────────────

/** `bun audit`, `npm audit`, `yarn audit`, `pnpm audit` … */
const AUDIT_WORD = /^(?:bun|npm|yarn|pnpm)$/;
const AUDIT_SUBCOMMAND = 'audit';
/** … or this repository's wrapper, which keeps the audit's exit status. */
const AUDIT_WRAPPER = /(?:^|\/)ci-bun-audit\.sh$/;

/** Words that may follow `;` without replacing the audit's exit status. */
const SHELL_KEYWORDS = new Set(['then', 'do', 'fi', 'done', 'else', 'elif', 'esac', '}', ')']);

/** Operators that end the statement a `!` belongs to. */
const STATEMENT_END = new Set([';', '&', '|', '|&', '&&', '||', '{', '}']);

/**
 * Split one shell line into words and control operators. Quotes, backslash
 * escapes and redirections (`2>&1`, `>&2`, `&>file`) stay inside their word, so
 * the `&` of `2>&1` is not read as a background operator. This is a tokenizer,
 * not a shell: it exists so the rules below look at the operator that follows
 * the audit command instead of at characters inside its arguments.
 */
function tokenizeShellLine(line) {
  const tokens = [];
  let word = '';
  let quote = null;
  let paramBraces = 0;
  const flush = () => {
    if (word) tokens.push({ type: 'word', value: word });
    word = '';
  };
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      word += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      word += ch;
      continue;
    }
    if (ch === '\\') {
      word += ch + (line[i + 1] ?? '');
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      flush();
      continue;
    }
    if (ch === '#' && !word) break; // comment to the end of the line
    if (ch === '{' && word.endsWith('$')) {
      word += ch;
      paramBraces++;
      continue;
    }
    if (ch === '}' && paramBraces > 0) {
      word += ch;
      paramBraces--;
      continue;
    }
    if (ch === '&' && (/(?:<|>)$/.test(word) || line[i + 1] === '>')) {
      word += ch; // redirection: 2>&1, >&2, &>file
      continue;
    }
    const two = line.slice(i, i + 2);
    if (two === '&&' || two === '||' || two === '|&') {
      flush();
      tokens.push({ type: 'op', value: two });
      i++;
      continue;
    }
    if (';&|(){}'.includes(ch)) {
      flush();
      tokens.push({ type: 'op', value: ch });
      continue;
    }
    word += ch;
  }
  flush();
  return tokens;
}

/** Token indexes of the audit invocations on a line. */
function auditCommandIndexes(tokens) {
  const found = [];
  for (let t = 0; t < tokens.length; t++) {
    const tk = tokens[t];
    if (tk.type !== 'word') continue;
    const isWrapper = AUDIT_WRAPPER.test(tk.value);
    const isAudit =
      AUDIT_WORD.test(tk.value) &&
      tokens[t + 1]?.type === 'word' &&
      tokens[t + 1].value === AUDIT_SUBCOMMAND;
    if (isWrapper || isAudit) found.push(t);
  }
  return found;
}

function invokesAudit(run) {
  return String(run)
    .split('\n')
    .some((line) => auditCommandIndexes(tokenizeShellLine(line)).length > 0);
}

/**
 * Ways an audit's exit status gets replaced, scanned one line at a time. This
 * is a line scan, not a shell parser: it covers a pipe without pipefail, a `||`
 * fallback, a command after `;`, a background `&`, and an `if`/`while`
 * condition that does not fail the job, and leaves anything subtler to review.
 * Every hit is a failure, because each one makes a green job possible with a
 * failed audit.
 */
function auditRunProblems(run, where) {
  const problems = [];
  const lines = String(run).split('\n');
  // `pipefail` only counts in the step that runs the audit.
  const pipefail = lines.some((l) => !/^\s*#/.test(l) && /\bset\b.*\bpipefail\b/.test(l));

  lines.forEach((rawLine, i) => {
    const tokens = tokenizeShellLine(rawLine);
    for (const t of auditCommandIndexes(tokens)) {
      const at = `${where}.run:${i + 1}`;
      const shown = rawLine.trim();
      const report = (msg) => problems.push(`${at}: ${msg}: ${shown}`);

      // A `!` between the start of the statement and the command.
      let negated = false;
      for (let k = t - 1; k >= 0; k--) {
        const prev = tokens[k];
        if (prev.type === 'op' && STATEMENT_END.has(prev.value)) break;
        if (prev.type === 'word' && prev.value === '!') negated = true;
      }

      // The command's arguments are words; the first operator after them is
      // what decides whose exit status the line reports.
      let d = t + (AUDIT_WRAPPER.test(tokens[t].value) ? 1 : 2);
      while (d < tokens.length && tokens[d].type === 'word') d++;
      const firstOp = tokens[d]?.type === 'op' ? tokens[d].value : null;
      const firstNext = tokens[d + 1]?.type === 'word' ? tokens[d + 1].value : null;
      const isCondition = firstOp === ';' && (firstNext === 'then' || firstNext === 'do');

      if (isCondition && !negated) {
        report(
          'the audit is a non-negated `if`/`while` condition, so a failed audit takes the else ' +
            'branch and the line can report success; write `if ! <audit>; then exit 1; fi`',
        );
      } else if (negated && !isCondition) {
        report(
          '`!` inverts the audit exit status, so a failed audit becomes a successful line; only ' +
            'use `!` in an `if`/`while` condition that exits non-zero',
        );
      }

      let inBranch = false;
      for (let k = d; k < tokens.length; k++) {
        const op = tokens[k];
        if (op.type === 'word') {
          if (op.value === 'then' || op.value === 'do') inBranch = true;
          continue;
        }
        const next = tokens[k + 1];
        const nextWord = next?.type === 'word' ? next.value : null;
        if (op.value === '||') {
          report(
            'the audit command has a `||` fallback; a failed audit must not be able to continue ' +
              "with the fallback's exit status",
          );
        } else if (op.value === '&') {
          report('the audit command is backgrounded with `&`, so its exit status is discarded');
        } else if (op.value === '|' || op.value === '|&') {
          if (!pipefail) {
            report(
              'the audit command is piped and this step does not enable `pipefail`, so the step ' +
                'reports the last command status (0 for `tee`) instead of the audit status',
            );
          }
        } else if (op.value === ';') {
          if (nextWord === 'then' || nextWord === 'do') inBranch = true;
          else if (nextWord && !SHELL_KEYWORDS.has(nextWord) && !inBranch) {
            report(
              'another command follows the audit on the same line, so its exit status replaces ' +
                "the audit's",
            );
          }
        }
      }
    }
  });
  return problems;
}

let findings = 0;
const files = fs.readdirSync(workflowsDir).filter((f) => /\.ya?ml$/.test(f)).sort();

for (const file of files) {
  const full = path.join(workflowsDir, file);
  const problems = [];
  const raw = fs.readFileSync(full, 'utf8');
  // SHAs whose `uses:` line carries a `# vN` comment. YAML drops comments, so
  // this readability check has to read the raw text rather than the parsed doc.
  const commentedShas = new Set(
    [...raw.matchAll(/@([0-9a-f]{40})\s*#\s*v?\d/g)].map((m) => m[1]),
  );
  let doc;
  try {
    doc = yaml.load(raw);
  } catch (err) {
    console.log(`FAIL  ${file}\n        - YAML parse error: ${err.message}`);
    findings++;
    continue;
  }

  const jobs = doc?.jobs ?? {};
  const triggers = doc?.on ?? doc?.[true];

  if (!triggers) problems.push('missing `on:` trigger');
  if (!Object.keys(jobs).length) problems.push('no jobs defined');
  if (!doc?.permissions) problems.push('missing top-level `permissions:` (least privilege)');

  checkContexts(problems, 'concurrency', doc?.concurrency?.group, 'concurrency');
  for (const [k, v] of Object.entries(doc?.env ?? {})) checkContexts(problems, 'env', v, `env.${k}`);

  for (const [jobId, job] of Object.entries(jobs)) {
    const at = `jobs.${jobId}`;
    if (!job?.['runs-on'] && !job?.uses) problems.push(`${at}: no runs-on and no reusable-workflow uses`);
    if (!job?.steps?.length && !job?.uses) problems.push(`${at}: no steps`);
    if (!job?.['timeout-minutes']) problems.push(`${at}: no timeout-minutes (a hung job burns the 6h default)`);

    checkContexts(problems, 'jobs.*.if', job?.if, `${at}.if`, { bareIsExpression: true });
    checkContexts(problems, 'jobs.*.runs-on', job?.['runs-on'], `${at}.runs-on`);
    for (const [k, v] of Object.entries(job?.env ?? {})) checkContexts(problems, 'jobs.*.env', v, `${at}.env.${k}`);
    for (const [k, v] of Object.entries(job?.strategy ?? {})) checkContexts(problems, 'jobs.*.strategy', v, `${at}.strategy.${k}`);

    // Service containers: `options` sits under jobs.*.services (no `env`
    // context) while `env`/`credentials` sit under keys that do allow it.
    for (const [svc, def] of Object.entries(job?.services ?? {})) {
      const sat = `${at}.services.${svc}`;
      checkContexts(problems, 'jobs.*.services', def?.image, `${sat}.image`);
      checkContexts(problems, 'jobs.*.services', def?.options, `${sat}.options`);
      for (const [k, v] of Object.entries(def?.env ?? {})) checkContexts(problems, 'jobs.*.services.env', v, `${sat}.env.${k}`);
      for (const [k, v] of Object.entries(def?.credentials ?? {})) checkContexts(problems, 'jobs.*.services.credentials', v, `${sat}.credentials.${k}`);
    }
    for (const [k, v] of Object.entries(job?.container?.env ?? {})) checkContexts(problems, 'jobs.*.container.env', v, `${at}.container.env.${k}`);
    checkContexts(problems, 'jobs.*.container', job?.container?.image, `${at}.container.image`);
    for (const [k, v] of Object.entries(job?.outputs ?? {})) checkContexts(problems, 'jobs.*.outputs', v, `${at}.outputs.${k}`);

    // Rule 5 at job level: continue-on-error on a job that audits dependencies
    // makes the audit unable to fail the workflow.
    const audits = (job?.steps ?? []).filter((s) => typeof s?.run === 'string' && invokesAudit(s.run));
    if (audits.length && job?.['continue-on-error'] === true) {
      problems.push(`${at}: continue-on-error: true lets a failed dependency audit leave the workflow green`);
    }

    for (const [i, step] of (job?.steps ?? []).entries()) {
      const sat = `${at}.steps[${i}]${step?.name ? ` "${step.name}"` : ''}`;
      const previousIds = new Set(job.steps.slice(0, i).map(s => s.id).filter(Boolean));
      for (const ref of JSON.stringify(step).matchAll(/\bsteps\.([\w-]+)\.outputs\./g)) {
        if (!previousIds.has(ref[1])) problems.push(`${sat}: output references missing or later step ${ref[1]}`);
      }
      if (step?.uses) {
        const [name, ref] = String(step.uses).split('@');
        if (!SHA.test(ref ?? '')) {
          problems.push(`${sat}: \`${step.uses}\` is not pinned to a 40-char commit SHA`);
        } else if (!commentedShas.has(ref)) {
          // A trailing `# vN` comment keeps the pin readable and reviewable.
          // YAML strips comments, so this has to be checked against the raw text.
          problems.push(`${sat}: pinned \`${name}\` has no \`# vN\` comment naming the tag`);
        }
      }
      if (!step?.uses && !step?.run) problems.push(`${sat}: step has neither \`run\` nor \`uses\``);
      if (typeof step?.run === 'string') {
        problems.push(...auditRunProblems(step.run, sat));
        if (invokesAudit(step.run) && step?.['continue-on-error'] === true) {
          problems.push(`${sat}: continue-on-error: true lets a failed dependency audit leave the job green`);
        }
      }
      checkContexts(problems, 'jobs.*.steps.if', step?.if, `${sat}.if`, { bareIsExpression: true });
      for (const [k, v] of Object.entries(step?.env ?? {})) checkContexts(problems, 'jobs.*.steps.env', v, `${sat}.env.${k}`);
      for (const [k, v] of Object.entries(step?.with ?? {})) checkContexts(problems, 'jobs.*.steps.with', v, `${sat}.with.${k}`);
      checkContexts(problems, 'jobs.*.steps.name', step?.name, `${sat}.name`);
    }
  }

  if (problems.length) {
    console.log(`FAIL  ${file}`);
    for (const p of problems) console.log(`        - ${p}`);
    findings++;
  } else {
    console.log(`ok    ${file}  (${Object.keys(jobs).length} job(s))`);
  }
}

if (findings) {
  console.error(`\n${findings} workflow file(s) failed validation`);
  process.exit(1);
}
console.log(`\nAll ${files.length} workflows valid`);
