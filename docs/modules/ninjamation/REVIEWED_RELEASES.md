# Official AutomationPacks: reviewed releases

Repository: https://github.com/shotgunsensei/AutomationPacks. The observed
`main` revision matched the configured OperatorOS sync pin
`ca0e55fd086f6751a43964927166bfa69db012b6`. This does not attest to any
tenant's last successful sync. The pin supplies Apache-2.0 licensing but no
per-file release approval. The immutable reviewed manifest is intentionally
empty, and no runtime authority changes in this step.

## First release candidate

The closest candidate was `packs/powershell/pack5_inventory_health.ps1`,
Git blob `9593fe4283dea6899605daa4b9afb16283624626`, normalized SHA-256
`494c34a917ed502c4b8448795a3ecc926627426564ef6a2ae903928cfb6ffad4`.
The copies in the Datto and standalone folders are byte-identical. The original
is not a minimal read-only release: the default runs all actions, writes
reports, and gathers local account/asset data. The inventory CMD alternative
uses the Windows Installer product provider, which may run consistency checks.
The backup/recovery pack can alter shadow copies. None qualifies for direct
distribution based on this review. The existing scanner returned no critical
findings even for those examples; it is not sufficient release evidence.

First upstream change: publish a distinct, minimal Windows hardware/service
summary that emits only on stdout, collects no account/asset identifiers, and
requires neither external network access nor admin rights. Review and run that
new exact file only in a disposable Windows lab with read-only behavioral
assertions. Confirm the owning reviewer, applicable license, supported host,
minimal permissions and data footprint, and reference the review artifact in
a manifest PR. Pin repository, branch, commit, path, Git blob, and normalized
served-byte SHA-256. New upstream bytes require a new review.

## Activation after a reviewed artifact exists

For authenticated entitled organizations, expose a Ready to download label only
after matching the exact active current version from the tenant-scoped catalog
against the manifest. Recheck the same exact bytes within the download read
transaction and preserve module RBAC, tenant scope, existing entitlement/quota,
and established auditing. Do not bypass source-integrity or critical-finding
checks, adopt a missing provenance field, or expose a public download URL.
Do not change the submission/approval state machine for user scripts, invoke
a script, or enable any runner. A direct-download exception does not create
permission to generate TechDeck packages from unapproved tenant drafts.

Required integration tests: an entitled reader can download a reviewed
official version with its checksum/audit record; another tenant/version cannot;
manual imports, modified bytes, deprecated entries, absent review and exhausted
quota fail closed; downloaded bytes match the stored normalized hash.
