# Church volunteer roster import: verify the preview before saving

The reviewed CSV import sends only normalized volunteer names and teams. The
browser verifies that the roster preview contains the same mapped rows in
the same order. It checks repeat positions and totals from the returned rows.
It does not guess who is already on the roster: that remains the server's job.
A different row, impossible repeat position, or mismatched count withholds
the confirmation button.

After confirmation, success requires the same request reference and all three
counts: people added, existing people left unchanged and repeated rows skipped.
A missing or mismatched receipt does not open a new import or report success.
The existing approved request remains available for explicit retry; the server
continues to enforce exact proposal identity, role, and deduplication.
No additional CSV columns, messages, or merged identities are created.
