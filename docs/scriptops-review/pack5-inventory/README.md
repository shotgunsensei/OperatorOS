# Pack 5 inventory health: candidate only (not released)

**Status:** Proposed for named human code, license and redistribution review. This source is not included in the native reviewed manifest, tenant library, a runbook, or runtime. No approval, deployment, script execution on a real endpoint, or customer availability is asserted.

## Pinned origin and license

Repository: `shotgunsensei/AutomationPacks`, branch `main`, commit `ca0e55fd086f6751a43964927166bfa69db012b6`. The two source blobs were retrieved read-only from that exact commit and independently recomputed against their Git object identities. They are not reproduced here.

| Path | Git blob SHA-1 | Raw SHA-256 | Normalized SHA-256 (LF, trimEnd) |
|---|---|---|---|
| `packs/powershell/pack5_inventory_health.ps1` | `9593fe4283dea6899605daa4b9afb16283624626` | `cb2b9e6613a630abca43fe340f21e30aec4bd96419fd1f79b24042764bcea444` | `494c34a917ed502c4b8448795a3ecc926627426564ef6a2ae903928cfb6ffad4` |
| `packs/cmd/pack5_inventory_health.cmd` | `8e7b816d2046395507fdb79d6c4cdfb15bddbe7c` | `b07e6268618d1c396d177d347e199d32d89737659ec65c94c649f373a8a350dc` | `2f857c1f7a78e6b1ea55dd5b11736d455499311dbbfed2cb2044f7a4dbbfb544` |

The pinned repository LICENSE is Apache-2.0, Git blob `261eeb9e9f8b2b4b0d119366dda99c6fd7d35c64`; the exact license text is included alongside the candidate. Neither source file declares separate attribution or copyright text. A human must still verify origin, ownership and redistribution authority, and any NOTICE obligations; no such attestation is implied by this preparation. The candidate prominently identifies itself as modified.

The CMD original uses `wmic product`, which may trigger Windows Installer consistency checks/repairs, and writes fixed TEMP files containing inventory and event data. The PowerShell original defaults to all actions, including serial numbers, local usernames/logons, event records, printer names, fixed TEMP reports, and localized counter paths. These are not suitable for broad low-risk distribution without separate review. No CMD edition is proposed.

## Hardened PowerShell candidate

`InventoryHealth-Candidate.ps1`, Git blob `678d3012ec862b5845e2a0e8599b5d6e4ae1f91e`, LF raw SHA-256 `0469cc20a14f2390b8ab550905067517ad2c48d38c7dfbdb61e8d8e2846033c0`, catalog-normalized SHA-256 `74886f8880804b17113a4098efd62e9f475796b6f78f4f635fc2687d30c8cf5d`. This is a new derived edition, not the original upstream blob.

- Local OS version/build and available physical memory percentage, plus counts of fixed volumes, volumes with valid size/free-space information and those below 10% free. No raw names, identifiers, installed software, service/event records, firmware, account details, volume paths or serials.
- Exactly two local CIM reads; no remote computer/session, network access, application invocation, fixed output files, registry writes, repair, cleanup, elevated operation or automatic execution. One bounded JSON object to the caller; no raw errors. Output is operational information and still requires authorized local use. A disk free-space count is not SMART health, a security audit or a complete inventory.
- Missing, partial or unavailable measurements remain explicit; no zero-health or healthy inference. Units/counts are documented in the JSON property names. Windows PowerShell 5.1 is the candidate baseline, with actual target environment acceptance pending.

## Evidence and exact next gate

`powershell.exe -NoLogo -NoProfile -File docs/scriptops-review/pack5-inventory/Test-Candidate.ps1` performs a source digest lock, AST parse, exact allowed command check and synthetic local CIM mocking. Normal/partial, empty, and failing measurements were tested; raw private mock label/error does not leave the projection. No actual CIM read was run. Native `analyzePhase36Script` on the source returned zero findings, zero secret findings; this is not human approval or full environment acceptance.

The existing catalog mechanism pins a *particular upstream commit and path* and verifies raw Git blob and normalized content digest under the independent named human low-risk/read-only approval. The proposed content does not match that pinned upstream and **must not** be inserted into the current manifest or mislabeled as original. The manifest stays empty. After explicit human review, the owner must separately authorize exact upstream publication of the hardened edition, verify the new commit/path/blob/license and normalized digest, and authorize a carefully scoped catalog-pin update and named independent review record (reference, reviewer, date, low risk, read-only intent, first-party redistribution authorization). Then use the existing admin adoption and native member/TechDeck proof; never automatically execute on endpoints. With no such approval or new pinned source today, this remains review material only.
