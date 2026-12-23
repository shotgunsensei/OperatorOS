type InventoryNumber = { providerAccountId: string; phoneNumber: string; providerNumberId: string };

/** Only positive, unique evidence can resolve an uncertain provider purchase. */
export function exactManagedInventoryNumber<T extends InventoryNumber>(
  inventory: readonly T[], accountId: string, phone: string,
): T | undefined {
  const matches = inventory.filter(item=>item.providerAccountId===accountId && item.phoneNumber===phone);
  return matches.length===1 && /^PN[0-9a-f]{32}$/i.test(matches[0].providerNumberId) ? matches[0] : undefined;
}
