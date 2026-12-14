import {sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {canShowItemContribution,traceReceiptItems,type ItemTraceReceipt} from './food-stop-item-trace-math.js';
import {readStopLedgerInTransaction,type FoodStopTraceScope as Scope} from './food-register-stop-ledger.js';

type Receipt=ItemTraceReceipt&{stationId:string;stationLabel:string;menuId:string;receiptId:string};
export type StopItemTraceKey={stationId:string;menuId:string;itemId:string;variantId:string};
const matches=(a:StopItemTraceKey,b:StopItemTraceKey)=>a.stationId===b.stationId&&a.menuId===b.menuId&&a.itemId===b.itemId&&a.variantId===b.variantId;
type EvidenceRow={receiptId:string;quantity:number;beforeTaxTipsCents:string|null;ingredientCents:string|null};
type Row={stationId:string;stationLabel:string;menuId:string;itemId:string;variantId:string;name:string;variantName:string;
  quantity:number;receipts:number;missingPrice:number;missingCost:number;revenue:bigint;cost:bigint};
const countMax=200;

export async function readStopItemTrace(s:Scope,detail?:StopItemTraceKey){
  return db.transaction(async tx=>{
    const stop=await readStopLedgerInTransaction(tx,s);
    const register={grossCents:stop.cash.grossCents,refundCents:stop.cash.refundCents,
      netAfterRefundsCents:stop.cash.netAfterRefundsCents};
    const ids=JSON.stringify(stop.links.map(drawer=>drawer.id));
    const result=(await tx.execute<Receipt>(sql`
      WITH scoped AS (
        SELECT p.tenant_id,p.drawer_id,p.order_id,p.receipt_id,p.posted_at,p.receipt_quote,
          o.station_id,o.menu_id,o.total_cents,st.label
        FROM food_register_cash_postings p
        JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id
        JOIN food_register_stations st ON st.tenant_id=o.tenant_id AND st.id=o.station_id
        WHERE p.tenant_id=${s.tenant} AND p.drawer_id IN (SELECT jsonb_array_elements_text(${ids}::jsonb)) AND p.receipt_id IS NOT NULL
        ORDER BY p.drawer_id,p.receipt_id LIMIT ${countMax+1}
      )
      SELECT p.station_id AS "stationId",p.menu_id AS "menuId",p.label AS "stationLabel",p.receipt_id AS "receiptId",
        p.receipt_quote AS quote,p.total_cents AS "paidCents",u.status AS coverage,
        (SELECT json_agg(json_build_object('expected',mark.data,'ingredients',
          (SELECT json_agg(json_build_object('ingredientId',c.ingredient_id,'unit',c.ingredient_unit,'quantity',c.quantity) ORDER BY c.ingredient_id)
          FROM food_register_recipe_ingredients c WHERE c.tenant_id=r.tenant_id AND c.station_id=r.station_id AND c.recipe_id=r.id))
          ORDER BY mark.pos)
         FROM jsonb_array_elements(CASE WHEN s.coverage='covered' AND jsonb_typeof(s.recipe_lines)='array' THEN s.recipe_lines ELSE '[]'::jsonb END)
          WITH ORDINALITY mark(data,pos)
         LEFT JOIN food_register_recipes r ON r.tenant_id=p.tenant_id AND r.station_id=p.station_id AND r.id::text=mark.data->>'recipeId'
          AND r.menu_id=p.menu_id AND r.item_id=mark.data->>'itemId' AND r.variant_id=mark.data->>'variantId'
          AND r.revision::text=mark.data->>'recipeRevision') AS plans,
        (SELECT json_agg(json_build_object('ingredientId',c.ingredient_id,'unit',c.unit,'quantity',c.quantity,'evidence',
          CASE WHEN e.ingredient_id IS NOT NULL THEN json_build_object('unit',e.unit,'netCents',e.net_cents,'netQuantity',e.net_quantity,
            'sourceDateOK',e.purchase_date<=(p.posted_at AT TIME ZONE 'UTC')::date) ELSE NULL END) ORDER BY c.ingredient_id)
         FROM food_register_sale_stock_components c LEFT JOIN food_register_receipt_cost_evidence e
          ON e.tenant_id=c.tenant_id AND e.station_id=c.station_id AND e.drawer_id=c.drawer_id AND e.receipt_id=c.receipt_id
          AND e.ingredient_id=c.ingredient_id
         WHERE c.tenant_id=p.tenant_id AND c.station_id=p.station_id AND c.drawer_id=p.drawer_id AND c.receipt_id=p.receipt_id) AS components
      FROM scoped p LEFT JOIN food_register_sale_stock_usage u
        ON u.tenant_id=p.tenant_id AND u.station_id=p.station_id AND u.drawer_id=p.drawer_id AND u.receipt_id=p.receipt_id AND u.order_id=p.order_id
      LEFT JOIN food_register_sale_recipe_snapshots s
        ON s.tenant_id=p.tenant_id AND s.station_id=p.station_id AND s.drawer_id=p.drawer_id AND s.order_id=p.order_id AND s.menu_id=p.menu_id
      ORDER BY p.drawer_id,p.receipt_id
    `)).rows;
    if(result.length>countMax)return {state:'receipt_limit' as const,register,taxCents:null,tipCents:null,receiptCount:stop.cash.receipts,
      unknownReceipts:stop.cash.receipts,rows:[],...(detail?{detail:null}:{})};
    const groups=new Map<string,Row>(), selected:EvidenceRow[]=[];
    const exactRegister=new Set(result.map(r=>r.receiptId)).size===result.length&&result.length===stop.cash.receipts&&
      stop.cash.grossCents!==null&&result.reduce((sum,r)=>sum+r.paidCents,0)===stop.cash.grossCents;
    let unrecognized=Math.max(0,stop.cash.receipts-result.length),tax=0,tip=0;
    for(const raw of result){
      const report=traceReceiptItems(raw);
      if(!report){unrecognized++;continue;}
      tax+=report.tax;tip+=report.tip;
      for(const group of report.groups){
        const key=[raw.stationId,raw.menuId,group.itemId,group.variantId].join(':');
        const prior=groups.get(key)??{stationId:raw.stationId,stationLabel:raw.stationLabel,menuId:raw.menuId,
          itemId:group.itemId,variantId:group.variantId,name:group.name,variantName:group.variantName,
          quantity:0,receipts:0,missingPrice:0,missingCost:0,revenue:0n,cost:0n};
        const sameLabel=prior.name===group.name&&prior.variantName===group.variantName;
        prior.quantity+=group.quantity;prior.receipts++;
        if(group.revenue===null||!sameLabel)prior.missingPrice++;else prior.revenue+=group.revenue;
        if(group.cost===null||!sameLabel)prior.missingCost++;else prior.cost+=group.cost;
        groups.set(key,prior);
        if(detail&&matches(detail,{...raw,...group}))selected.push({receiptId:raw.receiptId,quantity:group.quantity,
          beforeTaxTipsCents:group.revenue?.toString()??null,ingredientCents:group.cost?.toString()??null});
      }
    }
    const eligible=exactRegister&&canShowItemContribution(stop.state==='reviewed',stop.cash.refundCents,unrecognized);
    const ordered=[...groups.values()].sort((a,b)=>a.stationLabel.localeCompare(b.stationLabel)||a.name.localeCompare(b.name)||
      a.variantName.localeCompare(b.variantName)||a.menuId.localeCompare(b.menuId));
    const rows=ordered.slice(0,100).map(({revenue,cost,...row})=>({...row,
      beforeTaxTipsCents:exactRegister&&unrecognized===0&&!row.missingPrice?revenue.toString():null,
      ingredientCents:exactRegister&&unrecognized===0&&!row.missingCost?cost.toString():null,
      contributionCents:eligible&&!row.missingPrice&&!row.missingCost?(revenue-cost).toString():null}));
    const chosen=detail?ordered.find(row=>matches(detail,row)):undefined;
    const exactDetail=chosen&&exactRegister&&unrecognized===0&&chosen.receipts===selected.length?{
      key:detail!,receiptCount:selected.length,rows:selected.slice(0,20).map(row=>({...row,
        beforeTaxTipsCents:chosen.missingPrice?null:row.beforeTaxTipsCents,
        ingredientCents:chosen.missingCost?null:row.ingredientCents,
        contributionCents:eligible&&!chosen.missingPrice&&!chosen.missingCost&&row.beforeTaxTipsCents!==null&&row.ingredientCents!==null?
          (BigInt(row.beforeTaxTipsCents)-BigInt(row.ingredientCents)).toString():null,
      })),
    }:null;
    return {state:stop.cash.refundCents?'refunds_unallocated' as const:unrecognized||!exactRegister?'uncertain' as const:
      stop.state==='reviewed'?'reviewed' as const:'stop_unreviewed' as const,register,
      taxCents:unrecognized||!exactRegister?null:tax,tipCents:unrecognized||!exactRegister?null:tip,receiptCount:stop.cash.receipts,unknownReceipts:unrecognized,
      groupCount:ordered.length,rows,...(detail?{detail:exactDetail}:{})};
  });
}
