# Platform transactional email check

OperatorOS registration verification, invitation, and password-reset email use Resend. The server selects `EMAIL_FROM` first and `INVITE_FROM_EMAIL` only when the primary value is absent. A present API key or configured sender does not establish delivery.

Run manually from the authorized personal OperatorOS platform shell:

```sh
node --import tsx apps/api/src/scripts/email-sender-readiness.ts --check-provider
```

The command uses only a bounded, read-only GET of the existing Resend domain list. It reports the exact selected domain, but never the sender local-part, recipient data, key, domain IDs, or raw provider output. It neither sends email nor changes DNS, credentials, permissions, or provider resources. The normal core release gate and startup do not invoke it.

- **Sending-only key**: Resend intentionally rejects domain-read access for sending-only API keys (documented 401 restricted_api_key). Do not replace a least-privilege application key with full access merely to make this check pass. Review the exact sender domain and sending capability in the existing authorized Resend dashboard instead. 401/403 authentication or scope rejection is not evidence the sender domain is unverified.
- **Exact domain not listed or unverified**: Check the selected Resend account and DNS verification for the exact sender domain; parent/subdomain matches are not assumed.
- **Incomplete or unavailable**: No claim of verification; review the dashboard or explicitly retry when appropriate.
- **Verified and sending enabled**: Domain configuration readback only. Delivery, mailbox spam filtering, quota and provider acceptance of specific sends still need separate evidence.

Click tracking should remain disabled for transactional authentication links; verify this setting in the dashboard with existing access. No configuration change is performed by the command. Resend necessarily receives email content to send it; OperatorOS does not log reset capabilities, full links or recipients. The reset link uses the trusted auth host and a browser fragment, then posts the token in the body; a pasted-token fallback remains available.

Exit 0 means the exact domain's sending capability and disabled click tracking were read back, not successful email delivery. Exit 1 means provider/domain evidence is blocked or incomplete; exit 2 means the command was not explicitly authorized by its argument or was invoked in CI/test mode. No reason to broaden a production API key.

Provider references: [Resend List Domains](https://resend.com/docs/api-reference/domains/list-domains), [API key permissions](https://resend.com/docs/dashboard/api-keys/permissions), [error codes](https://resend.com/docs/api-reference/errors).
