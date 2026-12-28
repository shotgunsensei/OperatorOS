# Security Confirmation

## Customer workflow

In CallCommand AI, publish and assign a general receptionist workflow to a phone number. Under **Security Confirmation**, the tenant administrator loads settings and creates an association with a caller name, business email, company and unique six-digit code. A leading zero is valid. Use a random, distinct code; distribute it privately. Enable the step for the line and its exact published workflow revision. Admins can replace or revoke a code; the previous code is not displayed. Republish/reassignment of the workflow requires a fresh enable decision.

Inbound callers hear the keypad prompt before any call recording, speech collection, or realtime AI. They enter six digits, press `#` for immediate guest continuation, or press `*` and wait for the short inter-digit timeout. No input also continues as a guest. One incorrect code offers a retry; the next failure falls back to guest. Existing consent, receiving line assignment, call-capacity, receptionist and provider checks still apply. The caller never hears or receives an account name, email, or company as proof of a guessed code.

## Support routing, not account authentication

A code match identifies the administrator-maintained business contact for support routing. It does **not** grant access to data, permit password resets, MFA changes or allow security-sensitive actions. Technician ticket views label matched versus guest/unverified; native TechDeck, TradeFlowKit and PulseDesk follow-ups can include the matched business contact information. External email and signed API forwarding require explicit per-call review, a valid configured destination, and the opt-in checkbox for business contact information. No automatic external sends have been added. If the code association changes or is revoked before review/materialization, discard the match rather than silently selecting another contact.

## Safety and deployment

- The tenant administrator alone can create, rotate, revoke and enable the feature. Exact tenant, caller SID, inbound line, active lane and call state are checked in signed callbacks.
- No Mongo/Postgres migration, new provider credentials or vendor plan is required for this feature. The private workflow records use the existing v134 schema. The existing shared vault derives a separate keyed blind index; no raw code is returned, included in URLs, stored in app records, or passed to the AI. Reissue codes after a vault encryption-key rotation. The carrier receives keypad digits as part of its signed webhook; carrier-side logging/retention is a separate provider configuration consideration.
- Transaction locks, one active unique code per tenant, two attempts per call, caller and tenant rate limits, and version-pinned association rechecks prevent ordinary replay and arbitrary cross-tenant lookup. Six digits alone are intentionally low-assurance; technicians must use the normal verification procedure before sensitive support actions.
- Physical keypad, provider webhook/signature, and complete live call/recorded ticket tests remain release acceptance tasks. No real caller, email, SMS, purchase or account action should occur in automated tests.
