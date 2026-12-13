# Counted item cap proof, disposable only

This is an intentionally unmounted PostgreSQL probe against a dedicated empty loopback database. It does not change OperatorOS checkout, label a counted snapshot as sellable inventory, serve a public route, accept money, or allocate real items.

One exact row lock protects concurrent claims against a counted station item. A paid allocation is permanent in the model; an unmodified, untouched hold can expire or cancel, while edited/ambiguous holds stay closed. An active offline session or unknown count refuses allocation. The probe does not establish production integration.

Before designing a live path, validate one consistent drawer → station → order lock order across admission, void, tender and offline-grant issuance; protect every tender behind the same exact durable allocation, deny opening an offline grant while enforcing counted caps, and version the receipt/order linkage without changing historical paid orders. Keep the production gate closed.

Evidence selector: `apps/api/test/food-stock-reservation-disposable.probe.ts`. Supply only an empty verified disposable loopback database named `food_cap_disposable_<id>`. The ordinary release suite and app do not invoke this probe.
