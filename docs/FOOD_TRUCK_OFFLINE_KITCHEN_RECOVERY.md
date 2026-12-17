# Food Truck: review offline cash tickets one prep lane at a time

Each routed lane of a newly synchronized offline cash sale starts in **Kitchen → Offline cash review**. This keeps it out of Active and Ready until prep staff check whether that lane's part of the order was already made. Only a current manager or the currently assigned lane staff can decide.

- **Send to prep** moves just this lane into its normal active queue and starts its new queue timestamp. Its remaining Ready and Recall workflow is unchanged.
- **Already fulfilled by hand** records this lane as done without sending it into the active or ready queue.
- Both choices preserve the original cash posting and receipt, and record the actor, receipt, timestamp, and command reference. A lost response can be retried by the same currently authorized person. A second choice or changed replay is rejected.

The additive schema must be applied through the ordered OperatorOS release before starting the API revision. It does not revisit prior offline transactions; if a pilot synchronized an order on an older revision, confirm the kitchen's actual work rather than replaying it. For a launch failure, disable new pilot enrollment and retain a forward-compatible API while reconciling retained journals and pending lanes. Do not restore an older API against this database after a recovered sale: it cannot distinguish pending or manually fulfilled rows from active work. This release has no downgrade path that preserves kitchen semantics without a forward fix. Do not drop recovery records or run a destructive down migration.

This slice does not grant an offline kitchen connection, send a ticket over a disconnected device, change offline pilot access, or add card settlement. Disposable API coverage exercises a signed two-lane batch, per-lane authorization, one lane released, one lane marked fulfilled, duplicate suppression, and unchanged cash. The exact-host browser coverage adds the branded Kitchen screen and manually fulfilled lane to the signed lost-response workflow. Verification status belongs to the exact integrated release record.
