# Pet Services: successor balance and validity (PET-14)

A manager checking the exact issued successor sees the reconciled ledger
snapshot and its UTC check date. The balance now distinguishes a cycle that
has not started, a cycle past its stated end, and a currently dated cycle
that still needs a separate visit eligibility check. The start and end
dates are inclusive. An impossible check date withholds the balance.

The dated message does not approve a booking, establish eligibility for a
specific pet, check freezes or service coverage, change credits, or move
money. The receipt is read-only and existing server authorization is
unchanged. This does not complete recurring plans or customer checkout.
