// Pure integer-cent rules. Prices and modifier definitions must be loaded by the
// server from a trusted menu version, not accepted from the cashier's payload.
const MAX_CENTS = 999_999_999;

type Modifier = { id: string; name: string; cents: number };
type MenuLine = {
  name: string;
  unitCents: number;
  quantity: number;
  modifierGroups: readonly { minimum: number; maximum: number; options: readonly Modifier[] }[];
  selectedModifierIds: readonly string[];
};
type Charges = { discountCents: number; tipCents: number; taxBasisPoints: number };

function bounded(value: number, field: string, min: number, max: number) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`Invalid ${field}`);
  }
  return value;
}

function cents(value: number, field: string, min = 0) {
  return bounded(value, `${field} cents`, min, MAX_CENTS);
}

export function quoteOrder(items: readonly MenuLine[], charges: Charges) {
  bounded(items.length, 'order lines', 1, 100);
  const lines = items.map(item => {
    const quantity = bounded(item.quantity, 'quantity', 1, 100);
    const baseCents = cents(item.unitCents, 'menu price');
    const selected = new Set(item.selectedModifierIds);
    if (selected.size !== item.selectedModifierIds.length) throw new RangeError('Duplicate modifier');
    const seen = new Set<string>();
    const modifiers: Modifier[] = [];
    let unitCents = baseCents;
    for (const group of item.modifierGroups) {
      bounded(group.maximum, 'modifier maximum', 0, group.options.length);
      bounded(group.minimum, 'modifier minimum', 0, group.maximum);
      let picked = 0;
      for (const option of group.options) {
        if (seen.has(option.id)) throw new RangeError('Duplicate menu modifier');
        seen.add(option.id);
        if (!selected.delete(option.id)) continue;
        picked++;
        unitCents = cents(unitCents + cents(option.cents, 'modifier price'), 'unit price');
        modifiers.push({ id: option.id, name: option.name, cents: option.cents });
      }
      bounded(picked, 'modifier selection count', group.minimum, group.maximum);
    }
    if (selected.size !== 0) throw new RangeError('Unknown modifier');
    return { name: item.name, quantity, baseCents, unitCents, modifiers, lineCents: cents(unitCents * quantity, 'line total') };
  });
  const subtotalCents = cents(lines.reduce((sum, line) => sum + line.lineCents, 0), 'subtotal');
  const discountCents = bounded(charges.discountCents, 'discount cents', 0, subtotalCents);
  const tipCents = cents(charges.tipCents, 'tip');
  const taxBasisPoints = bounded(charges.taxBasisPoints, 'tax basis points', 0, 10_000);
  const taxableCents = subtotalCents - discountCents;
  const taxCents = Math.floor((taxableCents * taxBasisPoints + 5000) / 10000);
  const totalCents = cents(taxableCents + taxCents + tipCents, 'order total');
  return { lines, subtotalCents, discountCents, taxableCents, taxBasisPoints, taxCents, tipCents, totalCents };
}

export function applyCash(remaining: number, received: number) {
  const remainingCents = cents(remaining, 'remaining balance', 1);
  const receivedCents = cents(received, 'cash received', 1);
  const appliedCents = Math.min(remainingCents, receivedCents);
  return {
    receivedCents, appliedCents,
    changeCents: receivedCents - appliedCents,
    remainingCents: remainingCents - appliedCents,
  };
}

// Inputs are posted entries only. Callers must lock and close the session
// transactionally after checking for unfinished tenders; this does not do I/O.
export function closeDrawer(float: number, appliedCash: readonly number[], movements: readonly number[], counted: number) {
  const applied = appliedCash.reduce((sum, entry) => cents(sum + cents(entry, 'applied cash', 1), 'applied cash total'), 0);
  const net = movements.reduce((sum, entry) => bounded(sum + bounded(entry, 'cash movement cents', -MAX_CENTS, MAX_CENTS), 'cash movement total cents', -MAX_CENTS, MAX_CENTS), 0);
  const expectedCents = cents(cents(float, 'opening float') + applied + net, 'expected drawer');
  const countedCents = cents(counted, 'counted drawer');
  return { expectedCents, countedCents, varianceCents: countedCents - expectedCents };
}
