# Church Ops: keep the room booking date while browsing (CH-09)

The request form initially follows the visible schedule date. As soon as
someone starts typing or choosing a resource, the request holds that date.
Browsing another day does not move the draft or remove overnight phase
dates. The form has its own date control; deliberately changing it clears
optional phase dates for review but keeps the entered times.

After a successful request the schedule opens the actual submitted date.
The separate approval still controls whether anything is held. This change
does not alter conflict rules, campus clocks, roles, external calendars or
notifications. The phone fixtures check both same-day and overnight drafts.
