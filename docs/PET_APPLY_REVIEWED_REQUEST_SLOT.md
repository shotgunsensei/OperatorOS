# Apply a reviewed Pet timing option internally

A Pet manager can select one previously checked option on an exact still-pending staff timing request, then explicitly confirm an internal move. The option must come from the unique latest verified check, have no recorded block or unknown, match the original booking/version, current request/version, household/pet, and exact review/version. The original worker, room, service, duration, package, title and other booking data cannot be changed by this command.

The existing booked→booked appointment command acquires the normal tenant/module lock and runs its existing staff, room/turnaround, overlap, eligibility/intake and package/freeze constraints again. A versioned compare-and-swap performs the only appointment update. A separate private audit preserves the old and new date/time, request/review and booking versions. Any newly added conflict rolls back both the move and the audit; a concurrent retry cannot duplicate it. A successful move releases the old room/time allocation under normal scheduling and keeps the same package reservation. The original staff request and review/disposition are unchanged.

This is an internal appointment move, not proof of client approval, an external notification, a billing action, a new account or an owner portal. No shared schema or new app route is required.
