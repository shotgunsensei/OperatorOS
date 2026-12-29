export type KitchenReadyBatchInput={expectedActorId:string;action?:'recall';entries:{drawerId:string;orderId:string;commandId:string;revision:number;physicallyChecked:true}[]};
export type KitchenReadyBatchReceipt={id:string;stationId:string;lane:'hot'|'cold';actorId:string;action?:'recall';entries:KitchenReadyBatchInput['entries'];results:{drawerId:string;orderId:string;commandId:string;revision:number;readyAt:string|null}[]};
export type KitchenReadyBatchMarker={id:string;station:string;lane:'hot'|'cold';input:KitchenReadyBatchInput};
export const readyBatchKey=(tenant:string)=>'food-kitchen-ready-batch-v1:'+tenant;
const id=(v:unknown)=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
export function readReadyBatch(tenant:string):{marker:KitchenReadyBatchMarker|null;blocked:boolean}{
  try{const raw=sessionStorage.getItem(readyBatchKey(tenant));if(!raw)return {marker:null,blocked:false};const m=JSON.parse(raw) as KitchenReadyBatchMarker;
    if(!id(m.id)||!id(m.station)||!['hot','cold'].includes(m.lane)||!m.input||!id(m.input.expectedActorId)||(m.input.action!==undefined&&m.input.action!=='recall')||!Array.isArray(m.input.entries)||m.input.entries.length<2||m.input.entries.length>12||
      m.input.entries.some(e=>!id(e.drawerId)||!id(e.orderId)||!id(e.commandId)||!Number.isInteger(e.revision)||e.revision<0||e.physicallyChecked!==true))throw Error('Invalid saved ready batch');
    return {marker:m,blocked:false};}catch{return {marker:null,blocked:true};}
}
