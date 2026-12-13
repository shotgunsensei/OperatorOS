# Public launch evidence refresh

The old generated capability inventory described a smaller source release and no longer verified against the current tracked runtime. Regenerate it from the exact release branch:

```sh
node scripts/public-launch-capability-matrix.mjs --write
pnpm verify:public-launch
```

The verifier checks scoped source references, product boundaries, known catalog entries and the three mature source ledgers. Regenerating it does **not** prove a browser workflow, hosted deployment, real payment, customer account, device, or a provider integration. Keep exact signed browser and release evidence separately. In particular, FieldNode’s public information page does not prove separately configured appliance access, and a planned catalog entry cannot be sold or launched as active.

The six industry applications are tracked separately by their approved business acceptance ledger. Keep its feature proof and first effective scope distinct from this source inventory.

For a guarded local business check after compiling the exact revision and applying
its release schema to a fresh disposable PostgreSQL database, use
`pnpm test:business-readiness`. The lane exercises TechDeck resolution, a recorded
offline TradeFlowKit invoice payment at phone and desktop, and anonymous pricing
selection/seat-limit checks. The pricing flow stops at authentication; it does
not open live checkout or take money. These three subjects are not proof of every
module. Use `node scripts/parity/run-browser-tests.mjs --suite business-readiness --grep "<pattern>"`
to rerun just an affected case without removing the tested scope from the full lane.
