# Operator-only Twilio setup check

Run manually from the personal OperatorOS repository shell that already has the authorized platform Twilio environment. Do not paste credentials into a command, chat, or ticket.

```sh
node --import tsx apps/api/src/scripts/twilio-provider-readiness.ts --check-provider
```

This is a bounded **read-only** check, not an activation command. It does not run during startup, the release gate, or tenant activity. It refuses execution in CI and ordinary test environments. It reads the selected CallCommand REST account (including a bound connector if chosen by the runtime), the separate OutCall environment REST account, exact configured senders, and exact Verify service. Only masked sender/account suffixes and status are printed, never credentials, full numbers, or raw provider messages.

For each module:

- **Active account**: Twilio returned the exact current account and active status.
- **Sender owned and voice capable**: an exact E.164 match was returned on that account, including voice capability. An empty, complete, exact filtered list means the configured sender is not owned on that account. An incomplete or mismatched result is not ownership evidence.
- **Verify service account verified**: the exact service was returned for the account. No verification code was sent.
- **Authorization required**: the provider rejected credentials/permissions. Correct the matched account/key/secret or scope before trying again, not by switching accounts or buying a number.
- **Provider unavailable**: the check did not complete. Do not treat it as absence or readiness.
- **Conflict**: CallCommand and OutCall selected the same sender. Resolve to distinct authorized, owned lines. Do not purchase a line without separate approval.

The command returns 0 only when both modules' read checks pass and separate primary signing tokens are configured, 1 for blocked/unverified checks, or 2 for incorrect invocation or test execution. A pass does **not** authorize voice activation, confirm routing, prove a valid webhook signing token, prove tenant-specific ownership, prove delivery, or make a live call. Do not use this output to substitute for consent and tenant-specific go-live approval. The normal core release preflight remains independent of the optional carrier checks.

Provider documentation for the exact read endpoints: [Twilio IncomingPhoneNumber](https://www.twilio.com/docs/phone-numbers/api/incomingphonenumber-resource), [Twilio Verify Services](https://www.twilio.com/docs/verify/api/service). No POST, number acquisition, routing mutation, SMS, or call is performed.
