import {foodBusinessDayWindow} from '@operatoros/sdk/food-register-pricing';
type Amounts={opening:string;cash:string;movements:string;refunds:string;expected:string;counted:string;variance:string};
type Drawer={drawerId:string;openedAt:string};
export type StationCloseDay={stationId:string;start:string;end:string;observedAt:string;localDay?:string;timezone?:string;
  status:'sealed_only'|'no_sealed_drawers'|'unverified_drawers'|'too_many_drawers';totals:Amounts|null;
  sealed:(Drawer&Amounts&{closedAt:string})[];open:(Drawer&{isCarryIn:boolean})[];
  unverified:(Drawer&{closedAt:string|null})[]};
export function stationMoney(value:string){
  if(typeof value!=='string'||! /^-?\d{1,34}$/.test(value))return 'Unavailable';
  const n=BigInt(value),abs=n<0n?-n:n;
  return (n<0n?'−':'')+'$'+(abs/100n).toLocaleString('en-US')+'.'+String(abs%100n).padStart(2,'0');
}

const drawerProofFields = ['opening','cash','movements','refunds','expected','counted','variance'] as const;
const nonnegative = ['opening','cash','refunds','expected','counted'] as const;
const identifier = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const utc = (value:unknown):value is string => typeof value==='string' && /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString()===value;
const canonical = (value:unknown):value is string => typeof value==='string' && /^(?:0|-?[1-9][0-9]{0,33})$/.test(value);
const headers = 'station_id,drawer_id,window_utc_start,window_utc_end_exclusive,observed_at_utc,opened_at_utc,closed_at_utc,open_drawers_not_counted,opening_cash_cents,cash_applied_cents,movements_net_cents,refunds_cents,expected_cents,counted_cents,variance_cents';

/** Signed cents from verified seals only, not funds received in a bank account. */
export function stationCloseDayCsv(report:StationCloseDay,station:string,day:string,timezone?:string):string|null{
  const range=foodBusinessDayWindow(day,timezone);
  if(!range||!report||!identifier.test(station)||report.stationId!==station||report.status!=='sealed_only'||!report.totals||
    !utc(report.start)||!utc(report.end)||!utc(report.observedAt)||report.start!==range.start||report.end!==range.end||
    (timezone!==undefined&&(report.localDay!==day||report.timezone!==range.timezone))||report.observedAt<report.start||
    !Array.isArray(report.sealed)||!report.sealed.length||!Array.isArray(report.open)||!Array.isArray(report.unverified)||
    report.unverified.length||report.sealed.length+report.open.length>200)return null;
  const seen=new Set<string>();
  function acceptDrawer(id:unknown,openedAt:unknown){
    if(typeof id!=='string'||!identifier.test(id)||!utc(openedAt)||openedAt>report.observedAt||seen.has(id.toLowerCase()))return false;
    seen.add(id.toLowerCase());return true;
  }
  for(const row of report.open){
    if(!row||!acceptDrawer(row.drawerId,row.openedAt)||row.openedAt>=report.end||
      typeof row.isCarryIn!=='boolean'||row.isCarryIn!==(row.openedAt<report.start))return null;
  }
  const totals:Record<keyof Amounts,bigint>={opening:0n,cash:0n,movements:0n,refunds:0n,expected:0n,counted:0n,variance:0n};
  const lines=[headers];
  const rows=[...report.sealed];
  for(const row of rows){
    if(!row||!acceptDrawer(row.drawerId,row.openedAt)||!utc(row.closedAt)||row.closedAt<report.start||
      row.closedAt>=report.end||row.closedAt<row.openedAt||row.closedAt>report.observedAt||
      drawerProofFields.some(key=>!canonical(row[key]))||nonnegative.some(key=>row[key].startsWith('-')))return null;
    if(BigInt(row.opening)+BigInt(row.cash)+BigInt(row.movements)-BigInt(row.refunds)!==BigInt(row.expected)||
      BigInt(row.counted)-BigInt(row.expected)!==BigInt(row.variance))return null;
    for(const key of drawerProofFields)totals[key]+=BigInt(row[key]);
  }
  if(drawerProofFields.some(key=>!canonical(report.totals![key])||report.totals![key]!==totals[key].toString()))return null;
  rows.sort((a,b)=>a.closedAt.localeCompare(b.closedAt)||a.drawerId.localeCompare(b.drawerId));
  for(const row of rows)lines.push([station,row.drawerId,report.start,report.end,report.observedAt,row.openedAt,row.closedAt,
    report.open.length,...drawerProofFields.map(key=>row[key])].join(','));
  return lines.join('\r\n')+'\r\n';
}
