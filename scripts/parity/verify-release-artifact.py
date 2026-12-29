"""Read-only evidence check for an exact hosted test bundle. Never deploys."""
import argparse
import hashlib
import json
import re
import subprocess
import sys
import zipfile
from pathlib import Path

STEPS = (
    "faultlinelab-source-catalog phase39-production-hardening parity-report parity "
    "typecheck lint unit api integration-apply-reapply production-build route-control-static "
    "visual-contract-static exact-host-visual-accessibility production-preflight"
).split()

RECEIPT_PROOFS = {
    ("consignment-stock-tag.spec.ts",
     "manager receives a distinct batch, rejects duplicate input, and opens one immutable intake receipt on a phone"),
    ("pet-service-workflows.spec.ts",
     "pet manager approves an exact-cent internal invoice and downloads only billing details"),
    ("pet-service-workflows.spec.ts", "390px Pet visit invoice waits for the exact draft receipt"),
    ("pet-service-workflows.spec.ts", "390px Pet visit invoice waits for the exact approved receipt"),
    ("consignment-stock-tag.spec.ts",
     "manager verifies the exact dated pickup work-list receipt on a phone (wrong-reviewed-day)"),
    ("pet-service-workflows.spec.ts",
     "pet manager time off shows incomplete private evidence without breaking the rest of the desk"),
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(value, length):
    require(isinstance(value, str) and re.fullmatch(f"[0-9a-f]{{{length}}}", value),
            f"Expected a full lowercase {length}-character digest")
    return value


def verify(path, zip_hash, commit, tree, base, head, migration_hash, database_version,
           native_manifest=None, check_browser_reports=False, expected_primary_tests=None):
    for value in (commit, tree, base, head):
        sha(value, 40)
    for value in (zip_hash, migration_hash):
        sha(value, 64)
    require(base != head, "Expected distinct ordered merge parents")
    if expected_primary_tests is not None:
        require(check_browser_reports and type(expected_primary_tests) is int and expected_primary_tests > 0,
                "Expected primary test count requires browser reports and a positive integer")
    native_count = None
    browser_checks = {}
    with path.open("rb") as artifact:
        require(hashlib.file_digest(artifact, "sha256").hexdigest() == zip_hash,
                "Artifact digest mismatch")
        artifact.seek(0)
        with zipfile.ZipFile(artifact) as archive:
            def read(name):
                entries = [entry for entry in archive.infolist() if entry.filename == name]
                require(len(entries) == 1 and entries[0].file_size <= 2_000_000,
                        f"Missing, duplicate, or oversized record: {name}")
                data = archive.read(entries[0])
                return data, json.loads(data)

            _, release = read("operatoros-release.json")
            require(release["contractVersion"] == 1 and release["commit"] == commit,
                    "Release identity mismatch")
            build = sha(release["buildId"], 24)
            _, gate = read("parity/release-gate-results.json")
            rows = gate["results"]
            require(gate["schemaVersion"] == 1 and gate["complete"] is True
                    and gate["passed"] == len(STEPS) and gate["failed"] == 0
                    and [row["id"] for row in rows] == STEPS
                    and all(row["status"] == "PASS" and type(row["exitCode"]) is int
                            and row["exitCode"] == 0 for row in rows),
                    "Required gate evidence incomplete or not all passing")
            raw, plan = read("parity/migration-plan.json")
            require(hashlib.sha256(raw).hexdigest() == migration_hash,
                    "Migration plan differs from approved baseline")
            require(plan["contract"]["releaseVersion"] == database_version
                    and plan["contract"]["destructive"] is False,
                    "Unexpected database version or destructive migration")
            if native_manifest is not None:
                expected = json.loads(native_manifest.read_text(encoding="utf-8"))
                _, native = read("parity/industry-native-proof-audit.json")
                native_count = verify_native_workflows(native, expected)
            if check_browser_reports:
                _, receipts = read("parity/receipt-component-results.json")
                _, visuals = read("parity/visual-contract-verification.json")
                _, skip_audit = read("parity/playwright-skip-audit.json")
                require(isinstance(skip_audit, dict) and type(skip_audit.get("schemaVersion")) is int
                        and skip_audit["schemaVersion"] == 1 and skip_audit.get("skipped") == [],
                        "Primary browser skip audit is not clean")
                browser_checks = verify_browser_reports(receipts, visuals) | {"primarySkippedCases": 0}
                partitions = skip_audit.get("partitions")
                if partitions is not None:
                    require(isinstance(partitions, dict) and set(partitions) == {"production", "outcallTestAdapter"},
                            "Invalid primary browser evidence partitions")
                    _, production = read("parity/playwright-production-skip-audit.json")
                    _, outcall = read("parity/playwright-outcall-test-adapter-audit.json")
                    for label, record in (("production", production), ("outcallTestAdapter", outcall)):
                        counts = record.get("primary")
                        require(record.get("schemaVersion") == 1 and record.get("skipped") == []
                                and isinstance(counts, dict) and type(counts.get("selected")) is int
                                and type(counts.get("firstPass")) is int and counts["selected"] > 0
                                and counts["selected"] == counts["firstPass"] and counts == partitions[label],
                                "Unverified separate primary browser evidence")
                    require(outcall["primary"] == {"selected": 1, "firstPass": 1}
                            and skip_audit.get("primary") == {
                                "selected": production["primary"]["selected"] + 1,
                                "firstPass": production["primary"]["firstPass"] + 1},
                            "Isolated OutCall browser evidence not counted exactly once")
                    browser_checks["outcallTestAdapterCases"] = 1

                if expected_primary_tests is not None:
                    primary = skip_audit.get("primary")
                    require(isinstance(primary, dict) and type(primary.get("selected")) is int
                            and type(primary.get("firstPass")) is int
                            and primary["selected"] == expected_primary_tests == primary["firstPass"],
                            "Exact primary first-pass test count does not match")
                    browser_checks["primaryFirstPassCases"] = primary["firstPass"]
    headers = subprocess.check_output(
        ["git", "--no-replace-objects", "cat-file", "-p", commit], text=True, encoding="utf-8"
    ).split("\n\n", 1)[0].splitlines()
    require([line for line in headers if line.startswith(("tree ", "parent "))] ==
            [f"tree {tree}", f"parent {base}", f"parent {head}"], "Merge tree or ordered parents mismatch")
    return {"commit": commit, "tree": tree, "build": build, "checks": len(STEPS),
            "databaseVersion": database_version, "artifactSha256": zip_hash,
            "migrationSha256": migration_hash, "nativeProofCases": native_count, **browser_checks}


def verify_browser_reports(receipts, visuals):
    stats = receipts["stats"]
    for key, count in (("expected", len(RECEIPT_PROOFS)), ("unexpected", 0), ("skipped", 0), ("flaky", 0)):
        require(type(stats.get(key)) is int and stats[key] == count, "Receipt component totals are not clean")
    stack, seen = list(receipts["suites"]), set()
    while stack:
        suite = stack.pop()
        stack.extend(suite.get("suites", []))
        for spec in suite.get("specs", []):
            case = (spec["file"], spec["title"])
            require(case in RECEIPT_PROOFS and case not in seen, "Exact receipt cases do not match")
            seen.add(case)
            tests = spec["tests"]
            require(len(tests) == 1 and tests[0]["status"] == "expected"
                    and tests[0]["expectedStatus"] == "passed", "Receipt case did not pass on the first attempt")
            attempts = tests[0]["results"]
            require(len(attempts) == 1 and attempts[0]["status"] == "passed"
                    and type(attempts[0]["retry"]) is int and attempts[0]["retry"] == 0,
                    "Receipt case did not pass on the first attempt")
    require(seen == RECEIPT_PROOFS, "Exact receipt cases do not match")
    require(visuals["schemaVersion"] == 1 and type(visuals["modules"]) is int
            and visuals["modules"] == 13 and type(visuals["failures"]) is int and visuals["failures"] == 0
            and visuals["failureCounts"] == {} and visuals["issues"] == [], "Visual contract evidence is not clean")
    return {"receiptComponentCases": len(seen), "visualModules": visuals["modules"]}


def verify_native_workflows(audit, expected):
    groups, cases = expected["groups"], expected["ids"]
    for sequence in (groups, cases):
        require(isinstance(sequence, list) and sequence
                and all(isinstance(value, str) and re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", value)
                        for value in sequence)
                and len(set(sequence)) == len(sequence), "Invalid expected native workflow manifest")
    require(audit["schemaVersion"] == 2 and audit["groups"] == groups
            and audit["expected"] == len(cases) and audit["unexpected"] == 0
            and audit["passed"] is True and audit["results"] ==
            [{"id": case, "result": "passed"} for case in cases],
            "Required native workflow evidence incomplete or not all passing")
    return len(cases)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path)
    for flag in ("zip-hash", "commit", "tree", "base", "head", "migration-hash"):
        parser.add_argument(f"--{flag}", required=True)
    parser.add_argument("--database-version", required=True, type=int)
    parser.add_argument("--native-manifest", type=Path,
                        help="independently reviewed JSON object containing ordered groups and case ids")
    parser.add_argument("--check-browser-reports", action="store_true",
                        help="require a clean primary skip audit, six first-pass component fixtures and 13 visual contracts")
    parser.add_argument("--expected-primary-tests", type=int,
                        help="require an independently expected exact first-pass primary test count")
    args = parser.parse_args()
    try:
        print(json.dumps(verify(**vars(args)), sort_keys=True))
    except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile, subprocess.SubprocessError) as exc:
        print(f"Release evidence rejected: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
