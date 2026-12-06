#!/usr/bin/env python3
"""Pass 2 mutation runner for the eleven Pass-2 survivors and the M06 variants.

Each mutant is one textual substitution in one source file of the disposable
copy at /tmp/wp1-pass2/workspace. For every mutant the runner:

  1. asserts the pattern occurs exactly once in the target file,
  2. writes the mutated file,
  3. runs the regression suites (real exit code, JSON report, raw log),
  4. restores the original bytes and asserts sha256 equality with the pristine
     copy taken before the first mutant,
  5. classifies: exit != 0 with at least one failed assertion -> KILLED;
     exit == 0 -> the full suite is run as well, and a full-suite exit 0 is
     recorded as SURVIVED (the equivalence judgement is made in the report,
     not by this script).

Nothing under /home/user/alolabs_AI is written except the result files under
artifacts/verification/pr108-wp1-wp3/pass2/.
"""
import datetime
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time

WS = "/tmp/wp1-pass2/workspace"
BASE = "/tmp/wp1-pass2"
ART = "/home/user/alolabs_AI/artifacts/verification/pr108-wp1-wp3/pass2"
VITEST = ["node", "node_modules/vitest/vitest.mjs", "run"]
SUITES = [
    "__tests__/security/emergency-state-loader.test.ts",
    "__tests__/security/emergency-enforcement.test.ts",
    "__tests__/security/emergency-controls.test.ts",
]

STATE = "src/lib/governance/emergency-state.ts"
EMERGENCY = "src/lib/governance/emergency.ts"
QUEUE = "src/lib/job-queue.ts"
ROUTER = "src/lib/ai-router/router.ts"
GATEWAY = "src/lib/api-gateway.ts"
PRINCIPAL = "src/lib/platform/principal.ts"
HEALING = "src/lib/self-healing/index.ts"

M33B_OLD = """  if (!enabled && reason.length < MIN_LIFT_REASON_LENGTH) {
    throw new EmergencyControlError(
      400,
      'REASON_REQUIRED',
      `Lifting emergency controls requires a reason of at least ${MIN_LIFT_REASON_LENGTH} characters.`,
    );
  }
"""

MUTANTS = [
    {
        "id": "M02",
        "file": STATE,
        "old": "      return record.enabled === true || record.active === true;",
        "new": "      return record.enabled === true;",
        "mutation": "legacy {active} row ignored",
        "expected_test": "honours a legacy {active: true} row written by the older console",
    },
    {
        "id": "M04",
        "file": STATE,
        "old": "const STATE_CACHE_TTL_MS = 5_000;",
        "new": "const STATE_CACHE_TTL_MS = 600_000;",
        "mutation": "state cache TTL 5 s -> 10 min",
        "expected_test": "trusts a successful read for 5 seconds, then reads again",
    },
    {
        "id": "M05",
        "file": STATE,
        "old": "const UNAVAILABLE_CACHE_TTL_MS = 1_000;",
        "new": "const UNAVAILABLE_CACHE_TTL_MS = 600_000;",
        "mutation": "unavailable cache TTL 1 s -> 10 min",
        "expected_test": "retries an unreadable state after 1 second instead of caching the failure",
    },
    {
        "id": "M06a",
        "file": STATE,
        "old": "      sessionsRevokedAt: readTimestamp(byKey.get(SESSION_REVOCATION_KEY)),",
        "new": "      sessionsRevokedAt: null,",
        "mutation": "revocation-floor key never read (as tabled in the review)",
        "expected_test": "revoke_sessions invalidates database and legacy sessions and sets the floor",
    },
    {
        "id": "M06b",
        "file": STATE,
        "old": "export const SESSION_REVOCATION_KEY = 'emergency_sessions_revoked_at';",
        "new": "export const SESSION_REVOCATION_KEY = 'emergency_sessions_revoked_at_renamed';",
        "mutation": "revocation-floor key renamed through the shared constant (writer and reader together)",
        "expected_test": None,
    },
    {
        "id": "M06c",
        "file": STATE,
        "old": "      sessionsRevokedAt: readTimestamp(byKey.get(SESSION_REVOCATION_KEY)),",
        "new": "      sessionsRevokedAt: readTimestamp(byKey.get('emergency_sessions_revoked_at_renamed')),",
        "mutation": "revocation-floor key renamed on the reader side only",
        "expected_test": "revoke_sessions invalidates database and legacy sessions and sets the floor",
    },
    {
        "id": "M23",
        "file": QUEUE,
        "old": "  if (!gate.open) return [];",
        "new": "  if (false) return [];",
        "mutation": "processQueue ignores the queue stop",
        "expected_test": "claims nothing while queues are stopped, and runs the same row once the stop is lifted",
    },
    {
        "id": "M25",
        "file": QUEUE,
        "old": "  const jobs = gate.gpuOpen ? candidates : candidates.filter((job) => !isGpuJobType(job.jobType));",
        "new": "  const jobs = candidates;",
        "mutation": "processQueue GPU filter removed",
        "expected_test": "leaves GPU-class work queued while GPU jobs are stopped and runs ordinary work",
    },
    {
        "id": "M29",
        "file": ROUTER,
        "old": "    if (!state) return; // no fresh read: keep the last posture (fail closed by default)",
        "new": "    if (!state) { this.emergencyPaidCeiling = false; this.emergencyGlobalStop = false; return; }",
        "mutation": "router treats an unknown state as all clear",
        "expected_test": "keeps the paid ceiling closed and the last stop posture until a read succeeds",
    },
    {
        "id": "M33b",
        "file": EMERGENCY,
        "old": M33B_OLD,
        "new": "",
        "mutation": "stop-all lift without a reason is accepted (bulk-path check removed)",
        "expected_test": "refuses to lift every control without a reason, and writes nothing",
    },
    {
        "id": "M40",
        "file": GATEWAY,
        "old": "  if (await apiKeyBlockReason()) {\n    return null;\n  }\n",
        "new": "",
        "mutation": "gateway ignores the API-key block",
        "expected_test": "the gateway and the principal resolver refuse a valid key while keys are blocked",
    },
    {
        "id": "M41",
        "file": PRINCIPAL,
        "old": "    const blocked = await apiKeyBlockReason();\n    if (blocked) {",
        "new": "    await apiKeyBlockReason();\n    if (false) {",
        "mutation": "principal resolver ignores the API-key block",
        "expected_test": "the gateway and the principal resolver refuse a valid key while keys are blocked",
    },
    {
        "id": "M49",
        "file": HEALING,
        "old": "      emergency.source === 'unavailable' ||\n",
        "new": "",
        "mutation": "self-healing ignores an unreadable state",
        "expected_test": "recovers nothing while the emergency state cannot be read",
    },
    {
        "id": "M50",
        "file": HEALING,
        "old": "      emergency.globalStop ||\n",
        "new": "",
        "mutation": "self-healing ignores a global stop",
        "expected_test": "recovers nothing while a global stop is the only control engaged",
    },
]


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def now():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def run_vitest(tag, files):
    """Run vitest in the disposable copy; return (exit_code, duration_s, json_path, log_path)."""
    json_path = os.path.join(BASE, f"{tag}.json")
    log_path = os.path.join(BASE, f"{tag}.log")
    cmd = list(VITEST) + list(files) + ["--reporter=default", "--reporter=json", f"--outputFile.json={json_path}"]
    start = time.time()
    with open(log_path, "wb") as log:
        proc = subprocess.run(cmd, cwd=WS, stdout=log, stderr=subprocess.STDOUT, timeout=3600)
    return proc.returncode, round(time.time() - start, 2), json_path, log_path, cmd


def parse_report(json_path):
    with open(json_path, "r", encoding="utf-8") as fh:
        report = json.load(fh)
    failed = []
    for suite in report.get("testResults", []):
        for assertion in suite.get("assertionResults", []):
            if assertion.get("status") == "failed":
                failed.append(
                    {
                        "file": os.path.relpath(suite.get("name", ""), WS),
                        "fullName": assertion.get("fullName"),
                        "firstMessage": (assertion.get("failureMessages") or [""])[0].splitlines()[0:3],
                    }
                )
    return {
        "numTotalTests": report.get("numTotalTests"),
        "numPassedTests": report.get("numPassedTests"),
        "numFailedTests": report.get("numFailedTests"),
        "numPendingTests": report.get("numPendingTests"),
        "success": report.get("success"),
        "failed": failed,
    }


def main():
    only = set(sys.argv[1:])
    os.makedirs(BASE, exist_ok=True)
    os.makedirs(ART, exist_ok=True)
    pristine_dir = os.path.join(BASE, "pristine")
    os.makedirs(pristine_dir, exist_ok=True)

    # Pristine copies of every target file, taken before the first mutant.
    pristine = {}
    for mutant in MUTANTS:
        rel = mutant["file"]
        if rel in pristine:
            continue
        src = os.path.join(WS, rel)
        dst = os.path.join(pristine_dir, rel.replace("/", "__"))
        shutil.copyfile(src, dst)
        pristine[rel] = sha256(src)

    results_path = os.path.join(BASE, "results.json")
    results = {
        "runner": "wp1-pass2-mutation-runner",
        "started_utc": now(),
        "workspace": WS,
        "vitest": "node node_modules/vitest/vitest.mjs run",
        "suites": SUITES,
        "pristine_sha256": pristine,
        "mutants": [],
    }

    def flush():
        with open(results_path, "w", encoding="utf-8") as fh:
            json.dump(results, fh, indent=2)

    for mutant in MUTANTS:
        if only and mutant["id"] not in only:
            continue
        rel = mutant["file"]
        target = os.path.join(WS, rel)
        entry = {
            "id": mutant["id"],
            "file": rel,
            "mutation": mutant["mutation"],
            "old": mutant["old"],
            "new": mutant["new"],
            "expected_test": mutant["expected_test"],
            "started_utc": now(),
        }
        # The target must be pristine before the mutant is applied.
        with open(os.path.join(pristine_dir, rel.replace("/", "__")), "rb") as fh:
            original = fh.read()
        with open(target, "rb") as fh:
            current = fh.read()
        if current != original:
            with open(target, "wb") as fh:
                fh.write(original)
            entry["pre_restore"] = "target was not pristine; restored from the pristine copy"
        text = original.decode("utf-8")
        count = text.count(mutant["old"])
        entry["pattern_occurrences"] = count
        if count != 1:
            entry["status"] = "NOT_EXECUTED"
            entry["reason"] = f"pattern occurs {count} times; exactly one occurrence is required"
            entry["finished_utc"] = now()
            results["mutants"].append(entry)
            flush()
            print(f"[{mutant['id']}] NOT_EXECUTED pattern x{count}", flush=True)
            continue

        mutated = text.replace(mutant["old"], mutant["new"]).encode("utf-8")
        try:
            with open(target, "wb") as fh:
                fh.write(mutated)
            entry["mutated_sha256"] = sha256(target)
            code, seconds, json_path, log_path, cmd = run_vitest(f"mutant-{mutant['id']}", SUITES)
            report = parse_report(json_path)
            entry["targeted_run"] = {
                "command": " ".join(cmd),
                "cwd": WS,
                "exit_code": code,
                "duration_s": seconds,
                "json": os.path.basename(json_path),
                "log": os.path.basename(log_path),
                **report,
            }
            if code != 0 and report["numFailedTests"]:
                entry["status"] = "KILLED"
                entry["killed_by"] = [f["fullName"] for f in report["failed"]]
                entry["expected_test_failed"] = any(
                    (mutant["expected_test"] or "") in (f["fullName"] or "") for f in report["failed"]
                )
            elif code != 0:
                entry["status"] = "BLOCKED"
                entry["reason"] = "non-zero exit without a failed assertion (load error or unhandled error)"
            else:
                # Survived the regression suites: run the whole suite.
                fcode, fseconds, fjson, flog, fcmd = run_vitest(f"mutant-{mutant['id']}-full", [])
                freport = parse_report(fjson)
                entry["full_run"] = {
                    "command": " ".join(fcmd),
                    "cwd": WS,
                    "exit_code": fcode,
                    "duration_s": fseconds,
                    "json": os.path.basename(fjson),
                    "log": os.path.basename(flog),
                    **freport,
                }
                if fcode != 0 and freport["numFailedTests"]:
                    entry["status"] = "KILLED"
                    entry["killed_by"] = [f["fullName"] for f in freport["failed"]]
                    entry["killed_in"] = "full suite"
                    entry["expected_test_failed"] = any(
                        (mutant["expected_test"] or "") in (f["fullName"] or "") for f in freport["failed"]
                    )
                elif fcode != 0:
                    entry["status"] = "BLOCKED"
                    entry["reason"] = "full suite exited non-zero without a failed assertion"
                else:
                    entry["status"] = "SURVIVED"
        finally:
            with open(target, "wb") as fh:
                fh.write(original)
            entry["restored_sha256"] = sha256(target)
            entry["restore_matches_pristine"] = entry["restored_sha256"] == pristine[rel]
        entry["finished_utc"] = now()
        results["mutants"].append(entry)
        flush()
        print(
            f"[{mutant['id']}] {entry['status']} "
            f"targeted_exit={entry.get('targeted_run', {}).get('exit_code')} "
            f"failed={entry.get('targeted_run', {}).get('numFailedTests')} "
            f"full_exit={entry.get('full_run', {}).get('exit_code')} "
            f"restore_ok={entry.get('restore_matches_pristine')}",
            flush=True,
        )

    results["finished_utc"] = now()
    results["final_sha256"] = {rel: sha256(os.path.join(WS, rel)) for rel in pristine}
    results["all_targets_pristine"] = all(results["final_sha256"][rel] == pristine[rel] for rel in pristine)
    flush()
    shutil.copyfile(results_path, os.path.join(ART, "mutation-results.json"))
    for name in sorted(os.listdir(BASE)):
        if name.startswith("mutant-") and (name.endswith(".log") or name.endswith(".json")):
            shutil.copyfile(os.path.join(BASE, name), os.path.join(ART, name))
    print(f"RESULTS {results_path}", flush=True)
    print(f"ALL_TARGETS_PRISTINE={results['all_targets_pristine']}", flush=True)


if __name__ == "__main__":
    main()
