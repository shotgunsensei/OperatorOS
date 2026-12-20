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


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(value, length):
    require(isinstance(value, str) and re.fullmatch(f"[0-9a-f]{{{length}}}", value),
            f"Expected a full lowercase {length}-character digest")
    return value


def verify(path, zip_hash, commit, tree, base, head, migration_hash, database_version, native_manifest=None):
    for value in (commit, tree, base, head):
        sha(value, 40)
    for value in (zip_hash, migration_hash):
        sha(value, 64)
    require(base != head, "Expected distinct ordered merge parents")
    native_count = None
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
    headers = subprocess.check_output(
        ["git", "--no-replace-objects", "cat-file", "-p", commit], text=True, encoding="utf-8"
    ).split("\n\n", 1)[0].splitlines()
    require([line for line in headers if line.startswith(("tree ", "parent "))] ==
            [f"tree {tree}", f"parent {base}", f"parent {head}"], "Merge tree or ordered parents mismatch")
    return {"commit": commit, "tree": tree, "build": build, "checks": len(STEPS),
            "databaseVersion": database_version, "artifactSha256": zip_hash,
            "migrationSha256": migration_hash, "nativeProofCases": native_count}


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
    args = parser.parse_args()
    try:
        print(json.dumps(verify(**vars(args)), sort_keys=True))
    except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile, subprocess.SubprocessError) as exc:
        print(f"Release evidence rejected: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
