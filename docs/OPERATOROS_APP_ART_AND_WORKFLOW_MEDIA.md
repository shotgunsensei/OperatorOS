# App identity and instructional media

The app identity registry maps 33 products to a distinct 16:9 editorial hero, a separately optimized discovery thumbnail, and a compact local mark. TradeFlowKit and TechDeck retain their established marks. Pool Hall retains assets for its direct route, not a Secondary Modules entry. The assets are original brand illustrations, not product screenshots. Images are decorative where adjacent headings already identify the product. Hero and thumbnail byte budgets are checked in tests.

Keep artwork out of repetitive detail screens. On an entry screen, place the next action before introductory media. Keep screenshots and short demonstrations separate from marketing artwork: use actual screens captured with synthetic records, add captions or a transcript, avoid autoplay, and never imply that a practice screen is a live provider action. Suggested first captures: TradeFlowKit dispatch to invoice, TechDeck runbook opened from ScriptOps, CallCommand rehearsal, OutCall practice callback, and SnapProofOS template to mobile evidence. No videos are shipped by this change.


## TradeFlowKit Workday guide

The optional Workday queue guide uses three lossless WebP crops of the actual dashboard component, rendered with synthetic permit, visit, and invoice records. Capture source: `apps/web/e2e/tradeflowkit-workday-component.spec.ts` on the `c48cfc610e3f6ce4a67fd8b2b9d913c23ad63a66` workday baseline. The fixture deliberately denies its first finance read and returns the synthetic invoice after the user clicks **Retry financial data**. The outage and restored cards are distinct captures; neither imitates live provider or customer activity.

From `apps/web`, run `pnpm exec playwright test -c playwright.tradeflowkit-workday.config.ts`. The delivery-outage test saves the three element crops under `test-results/tradeflowkit-workday/`. Preserve each crop's natural dimensions and convert to lossless WebP when replacing the served assets in `public/media/operatoros/workflows/tradeflowkit/`. Keep all actionable copy in the adjacent captions. The disclosure test verifies the served images decode and are not requested before the guide opens.

### CallCommand receptionist rehearsal
- `choose-scenario.webp` (358 × 108) and `read-transcript.webp` (358 × 279) are real 390px Chromium crops of the fictional **After-hours answering** scenario, from the isolated voice rehearsal Playwright fixture at `a4c4e1e2f5189f3f6d9a91d94c660bac0814ec53`. The first crops the preset group; the second crops the numbered route, transcript toggle and sample transcript. No production account, number, call or provider data is present.
- The guide is optional and closed on entry. It inserts local screenshot URLs only while open; the visible captions contain the steps independently.

### OutCall callback rehearsal
- `simulated-ring.webp` (358 × 112) and `end-rehearsal.webp` (358 × 90) are 390px Chromium crops of the synthetic verified-self component fixture at `e0c2a695f19f5b99bf044de0edbc28262d585c72`. They show the simulated ring controls and confirmed practice cancellation beside the existing verification entry point. The fixture uses no real account, phone number, call or provider data.
- The two local WebP crops load only inside OutCall’s optional guide while expanded; CallCommand retains its own assets. Captions work independently, and the guide never changes verification or routes a call.
