export type DrawerOpeningMarker={tenant:string;station:string;cashier:string;drawerId:string;floatCents:number};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const text=(v:unknown):v is string=>typeof v==='string'&&!!v.trim()&&v.length<=200;
const money=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=999_999_999;
export const drawerOpeningMarkerKey=(tenant:string)=>'operatoros:register-opening:'+JSON.stringify(tenant);
export function readDrawerOpeningMarker(raw:string|null,tenant:string):DrawerOpeningMarker|null{
 if(raw===null)return null;
 const row=JSON.parse(raw);
 if(!row||row.tenant!==tenant||!text(row.station)||!text(row.cashier)||!text(row.drawerId)||!uuid.test(row.drawerId)||!money(row.floatCents))
  throw Error('This browser cannot verify the original opening cash.');
 return {tenant,station:row.station,cashier:row.cashier,drawerId:row.drawerId,floatCents:row.floatCents};
}
export function exactDrawerOpeningReceipt(row:{id?:unknown;stationId?:unknown;cashierId?:unknown;floatCents?:unknown;openedAt?:unknown;closedAt?:unknown}|null|undefined,basis:DrawerOpeningMarker):boolean{
 return !!row&&row.id===basis.drawerId&&row.stationId===basis.station&&row.cashierId===basis.cashier
  &&row.floatCents===basis.floatCents&&typeof row.openedAt==='string'&&Number.isFinite(Date.parse(row.openedAt))&&row.closedAt===null;
}
