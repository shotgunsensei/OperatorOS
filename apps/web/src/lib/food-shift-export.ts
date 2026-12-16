const amountColumns = [
  ['opening_float_cents','openingFloatCents'],['applied_cash_cents','appliedCashCents'],
  ['cash_movement_net_cents','movementNetCents'],['cash_refunded_cents','refundedCashCents'],
  ['expected_cents','expectedCents'],['counted_cents','countedCents'],['variance_cents','varianceCents'],
] as const;
const idPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const utcPattern=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
type Amount = typeof amountColumns[number][1];
export type FoodShiftExport = Record<Amount,number>&{stationId:string;drawerId:string;openedAt:string;closedAt:string};

export function foodShiftCsv(row:FoodShiftExport, station:string,drawer:string):string {
  const failure='The drawer export could not be verified. Reload that closed shift.';
  if(!idPattern.test(station)||!idPattern.test(drawer)||row.stationId!==station||row.drawerId!==drawer||
    ![row.openedAt,row.closedAt].every(value=>typeof value==='string'&&utcPattern.test(value)&&
      Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value)||row.openedAt>row.closedAt||
    amountColumns.some(([,key])=>!Number.isSafeInteger(row[key]))||
    [row.openingFloatCents,row.appliedCashCents,row.refundedCashCents,row.expectedCents,row.countedCents].some(value=>value<0))
    throw new Error(failure);
  if(BigInt(row.openingFloatCents)+BigInt(row.appliedCashCents)+BigInt(row.movementNetCents)-BigInt(row.refundedCashCents)!==BigInt(row.expectedCents)||
    BigInt(row.countedCents)-BigInt(row.expectedCents)!==BigInt(row.varianceCents))throw new Error(failure);
  // No free text or staff IDs: fixed headers, verified identifiers/dates, and signed base-10 cents only.
  return ['station_id,drawer_id,opened_at_utc,closed_at_utc,'+amountColumns.map(([name])=>name).join(','),
    [station,drawer,row.openedAt,row.closedAt,...amountColumns.map(([,key])=>row[key])].join(',')].join('\r\n')+'\r\n';
}
