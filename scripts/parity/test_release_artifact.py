"""Regression tests for the read-only release evidence check."""
import hashlib
import json
import runpy
import subprocess
import tempfile
import unittest
import warnings
import zipfile
from pathlib import Path
from unittest.mock import patch

VERIFIER = runpy.run_path(str(Path(__file__).with_name("verify-release-artifact.py")))
VERIFY = VERIFIER["verify"]
STEPS = VERIFIER["STEPS"]
TREE, BASE, HEAD, COMMIT = (character * 40 for character in "abcd")
RELEASE = "operatoros-release.json"
GATES = "parity/release-gate-results.json"
MIGRATION = "parity/migration-plan.json"
NATIVE = "parity/industry-native-proof-audit.json"


class ReleaseEvidenceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.artifact = Path(self.tmp.name) / "candidate.zip"
        self.documents = {
            RELEASE: {"contractVersion": 1, "commit": COMMIT, "buildId": "e" * 24},
            GATES: {
                "schemaVersion": 1, "complete": True, "passed": 14, "failed": 0,
                "results": [{"id": step, "status": "PASS", "exitCode": 0} for step in STEPS],
            },
            MIGRATION: {"contract": {"releaseVersion": 134, "destructive": False}},
        }
        self.baseline = self.digest(json.dumps(self.documents[MIGRATION]).encode())

    @staticmethod
    def digest(data):
        return hashlib.sha256(data).hexdigest()

    def check(self, duplicate=None, **overrides):
        with warnings.catch_warnings():
            if duplicate:
                warnings.simplefilter("ignore", UserWarning)
            with zipfile.ZipFile(self.artifact, "w") as archive:
                for name, doc in self.documents.items():
                    archive.writestr(name, json.dumps(doc))
                    if name == duplicate:
                        archive.writestr(name, json.dumps(doc))
        args = dict(path=self.artifact, zip_hash=self.digest(self.artifact.read_bytes()),
                    commit=COMMIT, tree=TREE, base=BASE, head=HEAD,
                    migration_hash=self.baseline, database_version=134)
        with patch.object(subprocess, "check_output", return_value=
                          f"tree {TREE}\nparent {BASE}\nparent {HEAD}\n\nSynthetic merge\n") as git:
            result = VERIFY(**(args | overrides))
            git.assert_called_once_with(["git", "--no-replace-objects", "cat-file", "-p", COMMIT],
                                        text=True, encoding="utf-8")
        return result

    def test_checks_exact_candidate(self):
        result = self.check()
        self.assertEqual((result["commit"], result["tree"], result["checks"],
                          result["databaseVersion"]), (COMMIT, TREE, 14, 134))

    def test_rejects_wrong_external_attestation(self):
        for changed, error in [
            ({"zip_hash": "0" * 64}, "digest mismatch"),
            ({"tree": "f" * 40}, "tree or ordered parents"),
            ({"base": HEAD, "head": BASE}, "tree or ordered parents"),
            ({"database_version": 133}, "Unexpected database version"),
        ]:
            with self.subTest(changed=changed), self.assertRaisesRegex(ValueError, error):
                self.check(**changed)

    def test_rejects_successful_but_different_release_identity(self):
        self.documents[RELEASE]["commit"] = "f" * 40
        with self.assertRaisesRegex(ValueError, "Release identity mismatch"):
            self.check()

    def test_rejects_incomplete_and_out_of_order_gates_even_with_green_summary(self):
        results = self.documents[GATES]["results"]
        removed = results.pop()
        with self.assertRaisesRegex(ValueError, "Required gate evidence"):
            self.check()
        results.insert(0, removed)
        with self.assertRaisesRegex(ValueError, "Required gate evidence"):
            self.check()

    def test_verifies_exact_native_case_ids_not_just_the_green_count(self):
        cases, groups = ["signed-intake", "phone-handoff"], ["proof-group"]
        manifest = Path(self.tmp.name) / "native.json"
        manifest.write_text(json.dumps({"groups": groups, "ids": cases}))
        doc = {"schemaVersion": 2, "groups": groups, "expected": 2, "unexpected": 0,
               "passed": True, "results": [{"id": case, "result": "passed"} for case in cases]}
        self.documents[NATIVE] = doc
        self.assertEqual(self.check(native_manifest=manifest)["nativeProofCases"], 2)
        doc["results"][1]["id"] = cases[0]
        with self.assertRaisesRegex(ValueError, "Required native workflow evidence"):
            self.check(native_manifest=manifest)
        del self.documents[NATIVE]
        with self.assertRaisesRegex(ValueError, "Missing, duplicate, or oversized record"):
            self.check(native_manifest=manifest)

    def test_rejects_duplicate_records_and_changed_migration_bytes(self):
        with self.assertRaisesRegex(ValueError, "duplicate"):
            self.check(duplicate=GATES)
        self.documents[MIGRATION]["additional"] = "not in the approved plan"
        with self.assertRaisesRegex(ValueError, "Migration plan differs"):
            self.check()


if __name__ == "__main__":
    unittest.main()
