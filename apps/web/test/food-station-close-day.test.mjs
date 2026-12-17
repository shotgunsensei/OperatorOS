import assert from 'node:assert/strict';
import test from 'node:test';
import * as stationClose from '../src/lib/food-station-close-day.ts';

const station='00000000-0000-4000-8000-000000000001', day='2027-01-02';
const drawer='00000000-0000-4000-8000-000000000002', open='00000000-0000-4000-8000-000000000003';
const amounts={opening:'1000',cash:'500',movements:'-100',refunds:'50',expected:'1350',counted:'1349',variance:'-1'};
const report={stationId:station,start:day+'T00:00:00.000Z',end:'2027-01-03T00:00:00.000Z',observedAt:'2027-01-02T20:30:00.000Z',
 status:'sealed_only',totals:amounts,sealed:[{drawerId:drawer,openedAt:'2027-01-02T11:00:00.000Z',closedAt:'2027-01-02T20:00:00.000Z',...amounts}],
 open:[{drawerId:open,openedAt:'2027-01-02T20:15:00.000Z',isCarryIn:false}],unverified:[]};
const exported=(r=report,s=station,d=day)=>stationClose.stationCloseDayCsv(r,s,d);
test('sealed cash CSV exports exact signed cents and explicitly excludes open drawers',()=>{
 const csv=exported();
 assert.equal(csv.split('\r\n')[0],'station_id,drawer_id,window_utc_start,window_utc_end_exclusive,observed_at_utc,opened_at_utc,closed_at_utc,open_drawers_not_counted,opening_cash_cents,cash_applied_cents,movements_net_cents,refunds_cents,expected_cents,counted_cents,variance_cents');
 assert.equal(csv.split('\r\n')[1],[station,drawer,report.start,report.end,report.observedAt,report.sealed[0].openedAt,report.sealed[0].closedAt,1,1000,500,-100,50,1350,1349,-1].join(','));
 assert.ok(!csv.includes(open));
});
test('station-day export refuses nonexact dates, unverified drawers, duplicate IDs, broken row or aggregate conservation, and injected fields',()=>{
 for(const r of [
  {...report,status:'unverified_drawers'},
  {...report,unverified:[{...report.open[0],closedAt:null}]},
  {...report,totals:{...amounts,variance:'0'}},
  {...report,sealed:[{...report.sealed[0],expected:'1351'}]},
  {...report,sealed:[report.sealed[0],report.sealed[0]]},
  {...report,sealed:[{...report.sealed[0],drawerId:'=1+1'}]},
  {...report,sealed:[{...report.sealed[0],closedAt:report.end}]},
  {...report,sealed:[{...report.sealed[0],closedAt:'2027-01-02T21:00:00.000Z'}]},
  {...report,totals:{...amounts,cash:'05'}},
  {...report,open:[{...report.open[0],drawerId:drawer}]},
 ]) assert.equal(exported(r),null);
 assert.equal(exported(report,open),null);
 assert.equal(exported(report,station,'2027-01-03'),null);
});
