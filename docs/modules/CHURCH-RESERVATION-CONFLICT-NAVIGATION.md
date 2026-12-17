# CH-09: Inspect the hold blocking a reservation

A coordinator reviewing a request can open the exact approved hold that the
loaded schedule identified as overlapping. The schedule moves to that hold's
setup date and resource and focuses its title, even if the request extends
overnight. The return action restores the previous date, filters, and blocked
request when the same version is still loaded. Unsaved request fields stay
intact. If an authenticated refresh changes the hold's version or status,
the desk no longer confirms the selected hold as current.

This is navigation through loaded data, not an availability check or booking
command. It neither releases the hold nor approves the request. Only the
existing authorized server approval can decide availability.
