# Fast release-source syntax preflight

The existing release runner invokes the installed, lockfile-pinned esbuild **before** starting its fourteen required qualification gates. It enumerates the entire tracked active source scope (plus nonignored, untracked local source) rather than depending on a merge-base, changed-file count, or assumption that typecheck includes tests.

- Scope: `apps/api`, `apps/web`, `apps/runner-gateway`, `apps/torqueshed-native`, `packages`, and `scripts`, including TS, TSX, MTS, CTS, test files and fixtures. Imported historical module snapshots under `apps/modules` are not part of this preflight's active integrated scope; their existing separate checks remain unchanged.
- Method: transform each file with the appropriate TS/TSX parser, bound concurrent reads/transforms, strict UTF-8 decoding, deterministic file/line diagnostic order. No imports or application/test code execute.
- On failure: stop immediately, write `build/parity/release-gate-results.json` with an explicit failed preflight and every existing gate marked not run. Exit nonzero. On success: retain preflight metadata and run all fourteen original gates in their original order.
- Run independently after the ordinary frozen-lockfile install: `node scripts/parity/check-release-source-syntax.mjs`.
- This is **syntax/transform only**, not a substitute for typecheck, lint, signed API tests, migration proof, build, browser assertions, or release qualification.

Motivation: #919 full qualification run 52406780373 reached the expensive API stage before discovering duplicate local declarations in two test files. A representative local one-pass scan of the integrated code at source commit `3c9910ffb902e5d5b7115ee2a331979e49695605` checked 3,378 active TypeScript-family files with esbuild 0.25.12, zero errors, in 1,930 ms. The focused runner and transform regression tests passed 8/8, including both API and browser duplicate declarations and early failure gating. This is local preflight evidence, not hosted qualification or production evidence.
