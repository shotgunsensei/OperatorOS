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

    def browser_reports(self):
        cases = VERIFIER["RECEIPT_PROOFS"]
        specs = [{"title": title, "file": file, "tests": [{"status": "expected", "expectedStatus": "passed",
                  "results": [{"status": "passed", "retry": 0}]}]} for file, title in cases]
        receipts = {"stats": {"expected": len(cases), "skipped": 0, "unexpected": 0, "flaky": 0},
                    "suites": [{"suites": [{"specs": specs}]}]}
        visuals = {"schemaVersion": 1, "modules": 13, "failures": 0, "failureCounts": {}, "issues": []}
        self.documents["parity/receipt-component-results.json"] = receipts
        self.documents["parity/visual-contract-verification.json"] = visuals
        self.documents["parity/playwright-skip-audit.json"] = {"schemaVersion": 1, "skipped": []}
        return receipts, visuals, specs

    def test_verifies_every_exact_receipt_and_visual_report(self):
        self.browser_reports()
        result = self.check(check_browser_reports=True)
        self.assertEqual((result["receiptComponentCases"], result["visualModules"],
                          result["primarySkippedCases"]), (6, 13, 0))

    def test_rejects_a_missing_or_nonempty_primary_skip_audit_despite_green_gate(self):
        self.browser_reports()
        name = "parity/playwright-skip-audit.json"
        del self.documents[name]
        with self.assertRaisesRegex(ValueError, "Missing, duplicate, or oversized record"):
            self.check(check_browser_reports=True)
        for audit in ({"schemaVersion": 1, "skipped": ["a required browser workflow"]},
                      {"schemaVersion": True, "skipped": []},
                      {"schemaVersion": 1, "skipped": {}}):
            self.documents[name] = audit
            with self.subTest(audit=audit), self.assertRaisesRegex(ValueError, "Primary browser skip audit"):
                self.check(check_browser_reports=True)

    def test_refuses_missing_short_and_retried_primary_inventory(self):
        self.browser_reports()
        audit = self.documents["parity/playwright-skip-audit.json"]
        options = dict(check_browser_reports=True, expected_primary_tests=477)
        with self.assertRaisesRegex(ValueError, "Exact primary first-pass"):
            self.check(**options)
        for primary in ({"selected": 476, "firstPass": 476}, {"selected": 477, "firstPass": 476},
                        {"selected": 477, "firstPass": "477"}):
            audit["primary"] = primary
            with self.subTest(primary=primary), self.assertRaisesRegex(ValueError, "Exact primary first-pass"):
                self.check(**options)
        audit["primary"] = {"selected": 477, "firstPass": 477}
        self.assertEqual(self.check(**options)["primaryFirstPassCases"], 477)
        with self.assertRaisesRegex(ValueError, "requires browser reports"):
            self.check(expected_primary_tests=477)

    def test_separate_outcall_adapter_inventory_remains_mandatory_and_exact(self):
        self.browser_reports()
        production = {"schemaVersion": 1, "skipped": [], "primary": {"selected": 476, "firstPass": 476}}
        outcall = {"schemaVersion": 1, "skipped": [], "primary": {"selected": 1, "firstPass": 1}}
        primary = self.documents["parity/playwright-skip-audit.json"]
        primary["primary"] = {"selected": 477, "firstPass": 477}
        primary["partitions"] = {"production": production["primary"], "outcallTestAdapter": outcall["primary"]}
        self.documents["parity/playwright-production-skip-audit.json"] = production
        options = dict(check_browser_reports=True, expected_primary_tests=477)
        with self.assertRaisesRegex(ValueError, "Missing, duplicate, or oversized record"):
            self.check(**options)
        self.documents["parity/playwright-outcall-test-adapter-audit.json"] = outcall
        self.assertEqual(self.check(**options)["outcallTestAdapterCases"], 1)
        outcall["primary"]["firstPass"] = 0
        with self.assertRaisesRegex(ValueError, "Unverified separate primary browser evidence"):
            self.check(**options)

    def test_rejects_omitting_the_pickup_day_fixture_with_an_adjusted_green_count(self):
        receipts, _, specs = self.browser_reports()
        specs[:] = [spec for spec in specs if "wrong-reviewed-day" not in spec["title"]]
        receipts["stats"]["expected"] = len(specs)
        with self.assertRaisesRegex(ValueError, "Receipt component totals"):
            self.check(check_browser_reports=True)

    def test_rejects_retried_or_misattributed_receipt_despite_green_summary(self):
        _, _, specs = self.browser_reports()
        attempt = specs[0]["tests"][0]["results"][0]
        attempt["retry"] = 1
        with self.assertRaisesRegex(ValueError, "first attempt"):
            self.check(check_browser_reports=True)
        attempt["retry"] = 0
        specs[0]["file"] = "other.spec.ts"
        with self.assertRaisesRegex(ValueError, "Exact receipt cases"):
            self.check(check_browser_reports=True)

    def test_rejects_missing_or_incomplete_visual_report(self):
        _, visuals, _ = self.browser_reports()
        visuals["failureCounts"] = {"layout": 1}
        with self.assertRaisesRegex(ValueError, "Visual contract evidence"):
            self.check(check_browser_reports=True)
        del self.documents["parity/visual-contract-verification.json"]
        with self.assertRaisesRegex(ValueError, "Missing, duplicate, or oversized record"):
            self.check(check_browser_reports=True)

    def test_rejects_duplicate_records_and_changed_migration_bytes(self):
        with self.assertRaisesRegex(ValueError, "duplicate"):
            self.check(duplicate=GATES)
        self.documents[MIGRATION]["additional"] = "not in the approved plan"
        with self.assertRaisesRegex(ValueError, "Migration plan differs"):
            self.check()


if __name__ == "__main__":
    unittest.main()
