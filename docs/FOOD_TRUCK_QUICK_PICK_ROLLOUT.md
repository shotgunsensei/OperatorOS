# Food Truck quick-pick compatibility and rollout
     
The optional number, letter, or generic food/drink icon is part of the immutable station menu definition. The shared reader accepts both original and marked editions. A pre-marker strict SDK rejects a marked edition; no existing private opaque extension accepts this data without affecting older readers. The server-side write gate does **not** make older readers safe after marked rows have been stored.

1. Reader phase: deploy the compatible SDK/API/web artifacts together with the quick-pick write selector unset. Verify existing and synthetic marked reads in disposable environments across station menu, checkout price/modifier validation, historical receipt, pickup stop menu, and previously provisioned offline workflow. Keep this reader-capable revision as the explicit rollback floor. Confirm exact hosted artifact and standard rollback smoke before selecting any real workspace.
2. Selected writer phase: only after approval, set `OPERATOROS_FOOD_QUICK_PICK_WRITES_TENANT_ID` to one canonical active tenant UUID. A real module manager may then publish markers for its scoped station. Platform override, other tenants, absent/malformed flags and read-only users cannot publish marks. Cashiers always read marked menus through normal station scope. Disable by removing the selector; exact reads and recorded publication replays remain safe on the new reader.

After first marked publication, retention includes inactive and future menu editions and existing pinned orders. Do not roll back to a pre-reader artifact or delete/rewrite stored immutable menus to make it work. Disabling marker writes is only a containment step. Any emergency data recovery must preserve all editions and have a separately reviewed export, tested conversion, and rollback of its own.

No live pilot has been enabled by this branch. This is a deploy procedure, not production authorization.
