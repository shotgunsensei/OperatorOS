# Consignment checkout: basket hold expiry

Checkout records an already accepted external tender; it does not collect
or refund money. A basket may be recorded only while every selected item has
a verifiable current hold for the signed-in shop and clerk. The client hides
the recording form and cash estimate at the first hold expiry. It also reads
the clock at submit time so a browser that delayed the timer cannot send a
stale checkout. If any hold end cannot be verified, refresh before acting.

Expiry does not release stock, record a sale, or dismiss an uncertain
checkout. Check the original external reference before taking further action
if tender may already have been accepted. The server continues to enforce
the authoritative hold, record version and checkout totals. Nothing changes
in the processing or recovery of a previously recorded receipt.
