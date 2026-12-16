export type SealedDrawerPin={id:string;version:number;shiftOn:string;closedOn:string;expectedCents:number;countedCents:number;
  varianceCents:number;receiptCount:number;receiptDigest:string};
export function sameSealedDrawer(pin:SealedDrawerPin,returned:unknown){
  if(!returned||typeof returned!=='object'||!/^[a-f0-9]{64}$/.test(pin.receiptDigest))return false;
  const close=returned as {id?:unknown;version?:unknown;archive?:Partial<SealedDrawerPin>|null};
  const facts=close.archive;
  return close.id===pin.id&&close.version===pin.version&&!!facts&&facts.shiftOn===pin.shiftOn&&facts.closedOn===pin.closedOn&&
    facts.expectedCents===pin.expectedCents&&facts.countedCents===pin.countedCents&&facts.varianceCents===pin.varianceCents&&
    facts.receiptCount===pin.receiptCount&&facts.receiptDigest===pin.receiptDigest;
}
