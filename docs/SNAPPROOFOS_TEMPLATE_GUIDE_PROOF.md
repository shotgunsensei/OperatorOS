# SnapProofOS optional template guide

The Templates screen includes one collapsed, keyboard-openable walkthrough. It does not select a template, choose a job, post data, or change permissions. The text stands on its own; the decorative screenshots load only after opening the walkthrough.

| Crop | Actual product UI state |
| --- | --- |
| `choose.webp` | Warranty repair tile selected in Templates |
| `attach.webp` | Exact synthetic job selected and successful readback after apply |
| `capture.webp` | Persisted Warranty repair steps opened in Mobile Capture |

These are tightly cropped captures of the real SnapProofOS workspace at 390px, using only the isolated component fixture. The fixture uses built-in template definitions and a constrained mock response for two named synthetic jobs; no tenant, credentials, production environment, vendor, or real evidence was used. The images do not establish signed backend behavior; the independent #419 signed rehearsal covers apply and Mobile Capture readback.

Run:

```sh
cd apps/web
pnpm exec playwright test -c playwright.snapproof-template-guide.config.ts
```

The component test verifies the explicit-choice flow, capture panel readback, keyboard opening and closing, no initial image requests, three successfully loaded WebP files, viewer read-only state, and no horizontal overflow at 390px and 1280px.
