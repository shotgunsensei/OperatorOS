import {sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {authorizeFoodStopManager,readStopLedgerInTransaction,RegisterStopLedgerError,type FoodStopTraceScope,type FoodStopTraceTransaction} from './food-register-stop-ledger.js';
import {compareSum,withheldOverlaps,pairIdentityFailure,type ComparisonFilter,type StationPairFilter} from './food-stop-comparison-shape.js';

type Scope=Omit<FoodStopTraceScope,'stop'>;
type Candidate={id:string;title:string;localDate:string};
type StopStatus='reviewed'|'other_station'|'refunds_unallocated'|'needs_review'|'overlap';
type StopCash=Pick<Awaited<ReturnType<typeof readStopLedgerInTransaction>>['cash'],
  'grossCents'|'refundCents'|'netAfterRefundsCents'|'beforeTaxAndTipsCents'|'taxCents'|'tipCents'>;
type ResultRow=Candidate&{status:StopStatus;cash:StopCash|null;drawerCount:number;
  separatelyRecordedRefundCents:number|null;reviewedContributionCents:number|null;costBreakdown:CostBreakdown|null};
type CostBreakdown={originalItemSalesCents:number;originalTaxCents:number;originalTipCents:number;refundItemCents:number;refundTaxCents:number;refundTipCents:number;foodCents:number;laborCents:number;feesCents:number};
const iso=(value:string|Date)=>new Date(value).toISOString();
const unavailable=()=>new RegisterStopLedgerError('REGISTER_STOP_LEDGER_NOT_FOUND');
const candidateLimit=50;

export async function compareFoodStops(s:Scope,filter:ComparisonFilter){
  return db.transaction(tx=>compareFoodStopsInTransaction(tx,s,filter));
}
async function compareFoodStopsInTransaction(tx:FoodStopTraceTransaction,s:Scope,filter:ComparisonFilter){
    await authorizeFoodStopManager(tx,s,false);
    const station=(await tx.execute<{id:string;label:string}>(sql`SELECT id,label FROM food_register_stations
      WHERE tenant_id=${s.tenant} AND id=${filter.stationId} FOR SHARE`)).rows[0];
    if(!station)throw unavailable();
    const ids=filter.stops??[];
    const candidates=(await tx.execute<Candidate>(sql`
      WITH current AS (SELECT DISTINCT ON(drawer_id) drawer_id,stop_id,action FROM food_register_stop_drawer_events
        WHERE tenant_id=${s.tenant} ORDER BY drawer_id,revision DESC)
      SELECT w.id,w.title,w.data->>'date' AS "localDate" FROM module_workflow_items w
      WHERE w.tenant_id=${s.tenant} AND w.module_slug='food-truck-ops' AND w.item_type='industry_v1:service_event'
        AND w.status='closed' AND w.deleted_at IS NULL
        AND (w.data->>'date')>=${filter.from} AND (w.data->>'date')<=${filter.through}
        AND EXISTS(SELECT 1 FROM current a JOIN food_register_drawers d ON d.tenant_id=w.tenant_id AND d.id=a.drawer_id
          WHERE a.stop_id=w.id AND a.action='link' AND d.station_id=${filter.stationId} AND d.closed_at IS NOT NULL)
        AND (${ids.length===0} OR w.id IN (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)))
      ORDER BY "localDate" DESC,w.id LIMIT ${candidateLimit+1}
    `)).rows;
    const window={from:filter.from,through:filter.through};
    if(!ids.length)return {state:'choose_stops' as const,station,window,candidates:candidates.slice(0,candidateLimit),
      truncated:candidates.length>candidateLimit,rows:[],totals:null};
    if(candidates.length!==ids.length)throw unavailable();
    const bounds:{drawerId:string;stopId:string;openedAt:string;closedAt:string}[]=[];
    const rows:ResultRow[]=[];
    for(const choice of candidates){
      const report=await readStopLedgerInTransaction(tx,{...s,stop:choice.id});
      const drawIds=report.links.map(link=>link.id);
      const drawers=(await tx.execute<{id:string;stationId:string;openedAt:Date|string;closedAt:Date|string}>(sql`
        SELECT d.id,d.station_id AS "stationId",d.opened_at AS "openedAt",d.closed_at AS "closedAt"
        FROM food_register_drawers d WHERE d.tenant_id=${s.tenant} AND d.closed_at IS NOT NULL
          AND d.id IN (SELECT jsonb_array_elements_text(${JSON.stringify(drawIds)}::jsonb))
      `)).rows;
      const allExact=drawers.length>0&&drawers.length===drawIds.length&&drawers.every(d=>d.stationId===station.id);
      const {grossCents,refundCents,netAfterRefundsCents,beforeTaxAndTipsCents,taxCents,tipCents}=report.cash;
      const split=refundCents===0?{itemsCents:0,taxCents:0,tipCents:0}:report.refundCategories??null;
      const {foodCents,laborCents,feesCents}=report.costs;
      const numbers=[grossCents,refundCents,netAfterRefundsCents,beforeTaxAndTipsCents,taxCents,tipCents,foodCents,laborCents,feesCents,report.contributionCents];
      const breakdown:CostBreakdown|null=allExact&&split&&numbers.every(Number.isSafeInteger)&&
        split.itemsCents+split.taxCents+split.tipCents===refundCents&&beforeTaxAndTipsCents!+taxCents!+tipCents! ===netAfterRefundsCents&&grossCents! - refundCents! === netAfterRefundsCents&&beforeTaxAndTipsCents! - foodCents! - laborCents! - feesCents! === report.contributionCents?
        {originalItemSalesCents:beforeTaxAndTipsCents!+split.itemsCents,originalTaxCents:taxCents!+split.taxCents,originalTipCents:tipCents!+split.tipCents,refundItemCents:split.itemsCents,refundTaxCents:split.taxCents,refundTipCents:split.tipCents,foodCents:foodCents!,laborCents:laborCents!,feesCents:feesCents!}:null;
      const ready=report.state==='reviewed'&&!!report.review&&breakdown!==null;
      let status:StopStatus='needs_review';
      if(!allExact)status='other_station';
      else if((refundCents??0)>0&&!split)status='refunds_unallocated';
      else if(ready)status='reviewed';
      if(allExact)bounds.push(...drawers.map(d=>({drawerId:d.id,stopId:choice.id,openedAt:iso(d.openedAt),closedAt:iso(d.closedAt)})));
      // Mixed stations withhold every number: the cash activity and direct costs cannot be attributed to this truck.
      const cash=allExact&&['reviewed','needs_review'].includes(report.state)
        ?{grossCents,refundCents,netAfterRefundsCents,beforeTaxAndTipsCents,taxCents,tipCents}:null;
      rows.push({...choice,status,cash,drawerCount:drawers.length,
        separatelyRecordedRefundCents:allExact&&Number.isSafeInteger(refundCents)?refundCents:null,
        reviewedContributionCents:ready?report.contributionCents:null,costBreakdown:ready?breakdown:null});
    }
    const overlap=withheldOverlaps(bounds);
    for(const row of rows)if(overlap.has(row.id)){
      row.status='overlap';row.reviewedContributionCents=null;row.cash=null;row.costBreakdown=null;
    }
    const ready=rows.every(row=>row.status==='reviewed'&&row.cash&&row.costBreakdown&&row.reviewedContributionCents!==null);
    const totals=ready?{
      grossCents:compareSum(rows.map(row=>row.cash!.grossCents!)),
      refundCents:compareSum(rows.map(row=>row.cash!.refundCents!)),
      netAfterRefundsCents:compareSum(rows.map(row=>row.cash!.netAfterRefundsCents!)),
      beforeTaxAndTipsCents:compareSum(rows.map(row=>row.cash!.beforeTaxAndTipsCents!)),
      taxCents:compareSum(rows.map(row=>row.cash!.taxCents!)),
      tipCents:compareSum(rows.map(row=>row.cash!.tipCents!)),
      reviewedContributionCents:compareSum(rows.map(row=>row.reviewedContributionCents!)),
      ...Object.fromEntries((['originalItemSalesCents','originalTaxCents','originalTipCents','refundItemCents','refundTaxCents','refundTipCents','foodCents','laborCents','feesCents'] as const).map(key=>[key,compareSum(rows.map(row=>row.costBreakdown![key]))])) as Record<keyof CostBreakdown,string>,
    }:null;
    return {state:ready?'reviewed' as const:'withheld' as const,station,window,candidates:[],truncated:false,rows,totals};
}
export async function compareFoodStationPair(s:Scope,input:StationPairFilter){
  const window={from:input.from,through:input.through};
  return db.transaction(async tx=>{
    const left=await compareFoodStopsInTransaction(tx,s,{...window,stationId:input.left,stops:input.leftStops});
    const right=await compareFoodStopsInTransaction(tx,s,{...window,stationId:input.right,stops:input.rightStops});
    let identityFailure:'identity_conflict'|'receipt_limit'|null=null;
    if(input.leftStops&&input.rightStops&&left.totals&&right.totals){
      // Verify the physical drawer/receipt identities across both cohorts.
      // Similar dates alone are expected across trucks; shared evidence is not.
      const stops=JSON.stringify([
        ...input.leftStops.map(id=>({id,side:'left'})),...input.rightStops.map(id=>({id,side:'right'})),
      ]);
      const found=(await tx.execute<{side:string;drawerId:string;receiptId:string|null}>(sql`
        WITH picked AS(SELECT x.id,x.side FROM jsonb_to_recordset(${stops}::jsonb) x(id varchar,side varchar)),
        current AS(SELECT DISTINCT ON(drawer_id) drawer_id,stop_id,action FROM food_register_stop_drawer_events
          WHERE tenant_id=${s.tenant} ORDER BY drawer_id,revision DESC)
        SELECT picked.side,d.id AS "drawerId",p.receipt_id AS "receiptId"
        FROM picked JOIN current c ON c.stop_id=picked.id AND c.action='link'
        JOIN food_register_drawers d ON d.tenant_id=${s.tenant} AND d.id=c.drawer_id AND d.closed_at IS NOT NULL
        LEFT JOIN food_register_cash_postings p ON p.tenant_id=d.tenant_id AND p.drawer_id=d.id AND p.receipt_id IS NOT NULL
        ORDER BY picked.side,d.id,p.receipt_id LIMIT 401`)).rows;
      identityFailure=pairIdentityFailure(found);
    }
    const state=!input.leftStops?'choose_stops' as const:
      left.totals&&right.totals&&identityFailure===null?'reviewed' as const:'withheld' as const;
    const column=(source:typeof left)=>({station:source.station,candidates:source.candidates,truncated:source.truncated,
      rows:source.rows.map(({id,title,localDate,status,drawerCount})=>({id,title,localDate,status,drawerCount})),
      totals:state==='reviewed'?source.totals:null});
    return {state,window,identityFailure,left:column(left),right:column(right)};
  },{isolationLevel:'repeatable read'});
}
