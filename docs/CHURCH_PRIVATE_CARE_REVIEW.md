# Private care consent and retention review

This is a read-only operator outcome for the existing, default-disabled private care pilot. It does not create a tenant policy, enable the worker, change configured retention, delete data, dispatch communications, or authorize broader member access.

- Requesters with the exact original current tenant membership can review their own active and historical record metadata and reopen their stored exact withdrawal receipt, including after a lost reply or browser reload. No private text is returned by the review routes. Rejoining a tenant does not inherit previous membership-scoped records or withdrawal authority.
- Only an exact currently consented, currently eligible recipient may check their own current access and cutoff. No recipient history is returned after revocation, expiry, withdrawn approval, lost membership or policy disablement.
- Managers may inspect **configured** request retention and recipient approval hours, the approved cleanup policy flag, and purge-worker configuration switch. This conveys no private case data or case counts about others, no proof that a worker completed, and no evidence of backup erasure or restoration.
- Existing operational text removal and retention mechanisms remain unchanged. An expired record whose ciphertext remains stored is not represented as purged. A signed withdrawal receipt or recorded cleanup timestamp is evidence only of operational-record text removal, not deletion of backups, replication, logs or all copies.
- Real policy activation, metadata and backup retention/disposition, role assignment, custody, restore continuity and key rotation remain separately approved production operations. Do not widen permissions or enable the purge worker based on this isolated proof.

The panel uses current signed no-store responses; the subject can reopen a selected record and the recipient can recheck current access. The recipient snapshot is cleared at its access cutoff, when the page is hidden or tenant scope changes, and on failed review. Displayed metadata is a checked snapshot, not continuous revocation monitoring.
