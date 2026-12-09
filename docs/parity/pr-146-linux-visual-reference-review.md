# Linux visual reference review for PR #146

The capture source is [Fail-closed release gate 48166829648](https://github.com/shotgunsensei/OperatorOS/actions/runs/48166829648), commit `d2521dab8ab867004954f5ebb9e7de990a144d3a`, Playwright visual artifact 16223896917. These are general module-parity captures from the synthetic Phase 21 tenant, not from production.

Reviewed the existing reference and captured default screenshot for each affected route at 1440, 1024, and 390 pixels. The new module logo, tinted header, two-pixel accent border, and dependent fixed Help positioning explain the common changes. The CallCommand AI, PulseDesk, and TechDeck desktop/tablet comparisons also show the intended searchable section navigation where the full sidebar is visible. The reviewed routes retained their primary content, workflow actions, and Help controls.

The 39 updated Linux PNGs cover only BrandForgeOS, CallCommand AI, FaultlineLab, Deploy Ops, Operator Pool Hall, Ninjamation, OutCall, PulseDesk, SnapProofOS, StudyForge AI, TechDeck, TorqueShed, and TradeFlowKit. Each file is an unmodified general module-parity actual from the run, with the existing width and two additional pixels of full-page height. Unchanged routes and Windows references were not refreshed.

The dedicated TradeFlowKit scenario had been pressing Tab before comparing the shared screenshot, mixing a visible skip link or focus and scroll state into a default-state layout check. It still checks keyboard focus, but after capture. Its overflow and mobile touch-target checks remain in place. No tolerance, exclusion, mask, access, or release gate was relaxed. The full hosted suite still needs to confirm that the two suites agree on the updated shared references and that the exact candidate passes every gate.
