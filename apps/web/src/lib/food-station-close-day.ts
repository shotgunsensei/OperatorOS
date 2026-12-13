type Amounts={opening:string;cash:string;movements:string;refunds:string;expected:string;counted:string;variance:string};
type Drawer={drawerId:string;openedAt:string};
export type StationCloseDay={stationId:string;start:string;end:string;observedAt:string;
  status:'sealed_only'|'no_sealed_drawers'|'unverified_drawers'|'too_many_drawers';totals:Amounts|null;
  sealed:(Drawer&Amounts&{closedAt:string})[];open:(Drawer&{isCarryIn:boolean})[];
  unverified:(Drawer&{closedAt:string|null})[]};
export function stationMoney(value:string){
  if(typeof value!=='string'||! /^-?\d{1,34}$/.test(value))return 'Unavailable';
  const n=BigInt(value),abs=n<0n?-n:n;
  return (n<0n?'−':'')+'$'+(abs/100n).toLocaleString('en-US')+'.'+String(abs%100n).padStart(2,'0');
}
