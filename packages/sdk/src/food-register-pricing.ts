import { z } from 'zod';

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/);
const label = z.string().trim().min(1).max(100);
const maximumCents = 999_999_999;
const money = z.number().int().min(0).max(maximumCents);
const option = z.object({ id: key, name: label, cents: money }).strict();
const group = z.object({
  id: key, name: label, minimum: z.number().int().min(0).max(8), maximum: z.number().int().min(1).max(8),
  options: z.array(option).min(1).max(12),
}).strict();
const variant = z.object({ id: key, name: label, priceCents: money.min(1) }).strict();
export const quickPickBadge=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('number'),value:z.number().int().min(1).max(99)}).strict(),
  z.object({kind:z.literal('letter'),value:z.string().regex(/^[A-Z]$/)}).strict(),
  z.object({kind:z.literal('icon'),value:z.enum(['meal','drink','coffee','dessert'])}).strict(),
]);
export type RegisterQuickPickBadge=z.infer<typeof quickPickBadge>;
const item = z.object({
  id: key, name: label, allergyNotes: z.string().trim().max(300),
  prepLane: z.enum(['hot','cold']).optional(),quickPickBadge:quickPickBadge.optional(),
  variants: z.array(variant).min(1).max(10), modifierGroups: z.array(group).max(8),
}).strict();
const unique = (ids: readonly string[]) => new Set(ids).size === ids.length;

export const registerMenuDefinition = z.object({
  label, taxBasisPoints: z.number().int().min(0).max(10_000),
  effectiveAt: z.string().datetime({ offset: true }).transform(value => new Date(value).toISOString()).nullable(),
  favoriteItemIds: z.array(key).max(24), items: z.array(item).min(1).max(60),
}).strict().superRefine((menu, ctx) => {
  const invalid = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
  const ids = menu.items.map(entry => entry.id);
  if (!unique(ids)) invalid(['items'],'Item IDs must be unique.');
  const available = new Set(ids);
  if (!unique(menu.favoriteItemIds) || menu.favoriteItemIds.some(id => !available.has(id))) {
    invalid(['favoriteItemIds'],'Favorites must be distinct items in this menu.');
  }
  const assignedBadges=new Set<string>();
  for (const [i,entry] of menu.items.entries()) {
    const badge=entry.quickPickBadge;
    if(badge&&badge.kind!=='icon'){
      const marker=badge.kind+':'+badge.value;
      if(assignedBadges.has(marker))invalid(['items',i,'quickPickBadge'],'Each number or letter marks one tile per edition.');
      assignedBadges.add(marker);
    }
    if (!unique(entry.variants.map(v => v.id))) invalid(['items',i,'variants'],'Variant IDs must be unique per item.');
    if (!unique(entry.modifierGroups.map(g => g.id)) || !unique(entry.modifierGroups.flatMap(g => g.options.map(o => o.id)))) {
      invalid(['items',i,'modifierGroups'],'Group and option IDs must be unambiguous per item.');
    }
    let maxPrice = Math.max(...entry.variants.map(v => v.priceCents));
    for (const [j,g] of entry.modifierGroups.entries()) {
      if (g.minimum > g.maximum || g.maximum > g.options.length) {
        invalid(['items',i,'modifierGroups',j],'Selection counts must match the available options.');
      }
      maxPrice += g.options.map(o => o.cents).sort((a,b) => b - a).slice(0,g.maximum).reduce((sum,n) => sum+n,0);
    }
    if (maxPrice > maximumCents) invalid(['items',i],'A variant and its add-ons exceed the maximum sale amount.');
  }
});

export type RegisterMenuDefinition = z.infer<typeof registerMenuDefinition>;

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

type Selection = { tipCents:number; lines:readonly {
  itemId:string; variantId:string; quantity:number; modifierIds:readonly string[];
}[] };

// Shared by the server and an enrolled offline drawer. The server must still
// source the definition from its own immutable menu row and re-price the sale.
export function quoteRegisterMenuSelection(menu:RegisterMenuDefinition,input:Selection) {
  const details=input.lines.map(selection=>{
    const item=menu.items.find(value=>value.id===selection.itemId);
    const variant=item?.variants.find(value=>value.id===selection.variantId);
    if(!item||!variant)throw new RangeError('Unknown menu item or variant');
    return {item,variant,selection};
  });
  const quoted=quoteOrder(details.map(({item,variant,selection})=>({
    name:item.name,unitCents:variant.priceCents,quantity:selection.quantity,
    modifierGroups:item.modifierGroups,selectedModifierIds:selection.modifierIds,
  })),{discountCents:0,tipCents:input.tipCents,taxBasisPoints:menu.taxBasisPoints});
  return {...quoted,lines:quoted.lines.map((line,i)=>({
    ...line,itemId:details[i].item.id,variantId:details[i].variant.id,
    variantName:details[i].variant.name,allergyNotes:details[i].item.allergyNotes,
    ...(details[i].item.prepLane?{prepLane:details[i].item.prepLane}:{}),
  }))};
}

export {foodBusinessDayWindow} from './food-business-day.js';
