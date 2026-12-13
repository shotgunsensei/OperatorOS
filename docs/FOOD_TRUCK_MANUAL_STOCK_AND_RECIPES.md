# Food Truck register: ingredient stock and recipes

Manager entry: Food Truck → Register → select a station → Stock and recipes.

Create an ingredient with a fixed base unit of grams, milliliters, or each. The balance starts as **Not counted yet**, not zero. Record an observed physical count before receiving or logging waste. Counts, received quantities, and waste retain the reason, quantity, signed change, resulting balance, revision, reference, actor and time. They cannot be changed through the history. Use a new physical count with the correct reason to reconcile a mistake. Stale requests cannot overwrite a newer balance, and retries of a recorded action return its original result. The optional threshold gives a low-stock cue, not automatic ordering.

For a selected menu and variant, build a local recipe draft and deliberately publish a new revision. Publication verifies the same active station/menu and that each ingredient belongs to the station. It preserves older versions and their original quantities—drafts and new published revisions do not overwrite them. Each recipe's quantities are for one base variant, excluding modifiers. Changing menus does not silently copy a recipe onto a different menu revision.

Sales and refunds **do not** change stock. This slice does not infer unit conversions, consume ingredients for a ticket, cost ingredients or stock, sync stock across trucks, manage lots or expiry, tie waste to a customer, or change kitchen routing. A sale-consumption slice would require versioned recipe snapshots on accepted orders, explicit quantities for modifiers, exact units, and a once-on-paid transactional ledger with defined offline, void, and refund behavior. Do not advertise those capabilities from this work.

Schema additions must be applied through the ordered OperatorOS release before enabling this application revision. If needed, roll back the feature entry only without deleting stock/audit/recipe history. Existing register money and kitchen queries do not read the stock schema.
