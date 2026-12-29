import {sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {canShowItemContribution,traceReceiptItems,type ItemTraceReceipt} from './food-stop-item-trace-math.js';
import {authorizeFoodStockManager,RegisterStockError} from './food-register-stock.js';
import {exactStopRefundCategories} from './food-stop-refund-evidence.js';
import {readStopLedgerInTransaction,RegisterStopLedgerError,type FoodStopTraceTransaction as Tx,type FoodStopTraceScope as Scope} from './food-register-stop-ledger.js';

type Receipt=ItemTraceReceipt&{stationId:string;stationLabel:string;menuId:string;receiptId:string;drawerId:string;orderId:string;issuedAt:Date|string;channel:string;exact:boolean;
  tenders:{kind:'cash';receivedCents:number;appliedCents:number;changeCents:number;postedAt:string}[]|null;refunds:{id:string;amountCents:number;recordedAt:string}[]};
export type StopItemTraceKey={stationId:string;menuId:string;itemId:string;variantId:string};
const matches=(a:StopItemTraceKey,b:StopItemTraceKey)=>a.stationId===b.stationId&&a.menuId===b.menuId&&a.itemId===b.itemId&&a.variantId===b.variantId;
type EvidenceRow={receiptId:string;quantity:number;beforeTaxTipsCents:string|null;ingredientCents:string|null};
type Row={stationId:string;stationLabel:string;menuId:string;itemId:string;variantId:string;name:string;variantName:string;
  quantity:number;receipts:number;missingPrice:number;missingCost:number;revenue:bigint;cost:bigint};
const countMax=200;

async function traceReceipts(tx:Tx,s:Pick<Scope,'tenant'>,ids:string,receiptId?:string,openStation?:string){
  return (await tx.execute<Receipt>(sql`
      WITH scoped AS (
        SELECT p.tenant_id,p.drawer_id,p.order_id,p.receipt_id,p.posted_at,p.receipt_quote,
          o.station_id,o.menu_id,o.total_cents,st.label,o.create_request->>'channel' AS channel,
          (o.quote=p.receipt_quote AND o.remaining_cents=0 AND o.voided_at IS NULL AND (${openStation??null}::varchar IS NOT NULL OR d.closed_at=c.closed_at))::boolean AS exact
        FROM food_register_cash_postings p
        JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id
        JOIN food_register_stations st ON st.tenant_id=o.tenant_id AND st.id=o.station_id
        JOIN food_register_drawers d ON d.tenant_id=p.tenant_id AND d.id=p.drawer_id AND d.station_id=o.station_id
        LEFT JOIN food_register_closes c ON c.tenant_id=d.tenant_id AND c.drawer_id=d.id
        WHERE p.tenant_id=${s.tenant} AND p.drawer_id IN (SELECT jsonb_array_elements_text(${ids}::jsonb)) AND p.receipt_id IS NOT NULL
          AND (${receiptId??null}::varchar IS NULL OR p.receipt_id=${receiptId??null})
          AND ((${openStation??null}::varchar IS NULL AND c.drawer_id IS NOT NULL) OR o.station_id=${openStation??null})
        ORDER BY p.drawer_id,p.receipt_id LIMIT ${countMax+1}
      )
      SELECT p.station_id AS "stationId",p.menu_id AS "menuId",p.label AS "stationLabel",p.receipt_id AS "receiptId",
        p.receipt_quote AS quote,p.total_cents AS "paidCents",u.status AS coverage,p.drawer_id AS "drawerId",p.order_id AS "orderId",p.posted_at AS "issuedAt",p.channel,p.exact,
        (SELECT json_agg(json_build_object('kind','cash','receivedCents',k.received_cents,'appliedCents',k.applied_cents,'changeCents',k.received_cents-k.applied_cents,
          'postedAt',k.posted_at) ORDER BY k.expected_version) FROM food_register_cash_postings k WHERE k.tenant_id=p.tenant_id AND k.drawer_id=p.drawer_id AND k.order_id=p.order_id) AS tenders,
        (SELECT coalesce(json_agg(json_build_object('id',r.operation_id,'amountCents',r.amount_cents,'recordedAt',r.recorded_at) ORDER BY r.recorded_at,r.operation_id),'[]'::json)
          FROM food_register_cash_refunds r WHERE r.tenant_id=p.tenant_id AND r.drawer_id=p.drawer_id AND r.receipt_id=p.receipt_id) AS refunds,
        (SELECT json_agg(json_build_object('expected',mark.data,'ingredients',
          CASE WHEN mark.data ? 'modifierRecipeId' THEN (mr.data->'ingredients')::json ELSE
            (SELECT json_agg(json_build_object('ingredientId',c.ingredient_id,'unit',c.ingredient_unit,'quantity',c.quantity) ORDER BY c.ingredient_id)
             FROM food_register_recipe_ingredients c WHERE c.tenant_id=r.tenant_id AND c.station_id=r.station_id AND c.recipe_id=r.id) END,
          'modifierSource',CASE WHEN mr.id IS NOT NULL THEN json_build_object('id',mr.id,'actorId',mr.created_by_user_id,
            'status',mr.status,'version',mr.version,'data',mr.data) ELSE NULL END)
          ORDER BY mark.pos)
         FROM jsonb_array_elements(CASE WHEN s.coverage='covered' AND jsonb_typeof(s.recipe_lines)='array' THEN s.recipe_lines ELSE '[]'::jsonb END)
          WITH ORDINALITY mark(data,pos)
         LEFT JOIN food_register_recipes r ON r.tenant_id=p.tenant_id AND r.station_id=p.station_id AND r.id::text=mark.data->>'recipeId'
          AND r.menu_id=p.menu_id AND r.item_id=mark.data->>'itemId' AND r.variant_id=mark.data->>'variantId'
          AND r.revision::text=mark.data->>'recipeRevision' AND NOT (mark.data ? 'modifierRecipeId')
         LEFT JOIN module_workflow_items mr ON mr.tenant_id=p.tenant_id AND mr.module_slug='food-truck-ops'
          AND mr.item_type='private_food_modifier_recipe_v1' AND mr.deleted_at IS NULL AND mr.id=mark.data->>'modifierRecipeId'
          AND mr.id=mark.data->>'recipeId' AND mr.status='published' AND mr.version=1
          AND mr.data->>'stationId'=p.station_id AND mr.data->>'menuId'=p.menu_id AND mr.data->>'itemId'=mark.data->>'itemId'
          AND mr.data->>'variantId'=mark.data->>'variantId' AND mr.data->>'revision'=mark.data->>'recipeRevision'
          AND mr.data->'modifierIds'=mark.data->'modifierIds') AS plans,
        (SELECT json_agg(json_build_object('ingredientId',c.ingredient_id,'unit',c.unit,'quantity',c.quantity,'currentName',i.name,'evidence',
          CASE WHEN e.ingredient_id IS NOT NULL THEN json_build_object('unit',e.unit,'netCents',e.net_cents,'netQuantity',e.net_quantity,
            'sourceDateOK',e.purchase_date<=(p.posted_at AT TIME ZONE 'UTC')::date,'sourceRef',e.source_ref,'purchaseDate',to_char(e.purchase_date,'YYYY-MM-DD')) ELSE NULL END) ORDER BY c.ingredient_id)
         FROM food_register_sale_stock_components c JOIN food_register_ingredients i ON i.tenant_id=c.tenant_id AND i.station_id=c.station_id AND i.id=c.ingredient_id
         LEFT JOIN food_register_receipt_cost_evidence e
          ON e.tenant_id=c.tenant_id AND e.station_id=c.station_id AND e.drawer_id=c.drawer_id AND e.receipt_id=c.receipt_id
          AND e.ingredient_id=c.ingredient_id
         WHERE c.tenant_id=p.tenant_id AND c.station_id=p.station_id AND c.drawer_id=p.drawer_id AND c.receipt_id=p.receipt_id) AS components
      FROM scoped p LEFT JOIN food_register_sale_stock_usage u
        ON u.tenant_id=p.tenant_id AND u.station_id=p.station_id AND u.drawer_id=p.drawer_id AND u.receipt_id=p.receipt_id AND u.order_id=p.order_id
      LEFT JOIN food_register_sale_recipe_snapshots s
        ON s.tenant_id=p.tenant_id AND s.station_id=p.station_id AND s.drawer_id=p.drawer_id AND s.order_id=p.order_id AND s.menu_id=p.menu_id
      ORDER BY p.drawer_id,p.receipt_id
    `)).rows;
}

/** Exact paid configuration cost, independent of stop review. No refund or margin attribution. */
export async function readReceiptConfigurationCost(s:{tenant:string;station:string;drawer:string;receipt:string;actor:string}){
 return db.transaction(async tx=>{
  await authorizeFoodStockManager(tx,s,false);const source=await traceReceipts(tx,s,JSON.stringify([s.drawer]),s.receipt,s.station);
  if(source.length!==1)throw new RegisterStockError('REGISTER_STOCK_NOT_FOUND');const raw=source[0];
  const common={stationId:s.station,drawerId:s.drawer,receiptId:s.receipt};
  if(!raw.exact)return {...common,status:'unavailable' as const,estimatedCents:null,configurations:[]};
  const report=traceReceiptItems(raw,true);if(!report||raw.coverage!=='deducted')return {...common,status:'unavailable' as const,estimatedCents:null,configurations:[]};
  const complete=report.groups.length>0&&report.groups.every(g=>g.cost!==null&&g.costComponents!==null&&Number.isSafeInteger(g.quantity)&&g.quantity>0);
  const configurations=report.groups.map(g=>({itemId:g.itemId,variantId:g.variantId,name:g.name,variantName:g.variantName,modifierIds:g.modifierIds??[],quantity:g.quantity,estimatedCents:complete?g.cost!.toString():null,averagePortionCents:complete?((2n*g.cost!+BigInt(g.quantity))/(2n*BigInt(g.quantity))).toString():null}));
  return {...common,status:complete?'complete' as const:'missing_evidence' as const,estimatedCents:complete?report.groups.reduce((n,g)=>n+g.cost!,0n).toString():null,configurations};
 },{isolationLevel:'repeatable read',accessMode:'read only'});
}
export async function readStopItemTrace(s:Scope,detail?:StopItemTraceKey){
  return db.transaction(async tx=>{
    const stop=await readStopLedgerInTransaction(tx,s);
    const register={grossCents:stop.cash.grossCents,refundCents:stop.cash.refundCents,
      netAfterRefundsCents:stop.cash.netAfterRefundsCents};
    const ids=JSON.stringify(stop.links.map(drawer=>drawer.id));
    const result=await traceReceipts(tx,s,ids);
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

export async function readStopItemReceiptEvidence(s:Scope,key:StopItemTraceKey,receiptId:string){
  return db.transaction(async tx=>{
    const stop=await readStopLedgerInTransaction(tx,s);
    const drawerIds=stop.links.map(d=>d.id),rows=await traceReceipts(tx,s,JSON.stringify(drawerIds),receiptId);
    const raw=rows[0],report=raw&&traceReceiptItems(raw);
    const group=report?.groups.find(g=>matches(key,{...raw,...g}));
    if(rows.length!==1||!raw||!report||!group||raw.exact!==true||!['walk-up','pickup'].includes(raw.channel)||!Array.isArray(raw.tenders)||!raw.tenders.length||
      raw.tenders.some(t=>t.kind!=='cash'||!Number.isSafeInteger(t.receivedCents)||!Number.isSafeInteger(t.appliedCents)||t.appliedCents<1||t.receivedCents-t.appliedCents!==t.changeCents)||
      raw.tenders.reduce((sum,t)=>sum+t.appliedCents,0)!==raw.paidCents||!Array.isArray(raw.refunds)||raw.refunds.some(r=>!Number.isSafeInteger(r.amountCents)||r.amountCents<1))
      throw new RegisterStopLedgerError('REGISTER_STOP_LEDGER_NOT_FOUND');
    const refunds=raw.refunds.reduce((sum,r)=>sum+r.amountCents,0);
    if(refunds>raw.paidCents)throw new RegisterStopLedgerError('REGISTER_STOP_LEDGER_NOT_FOUND');
    const proof=refunds>0&&s.includeRefundCategories&&stop.state==='reviewed'&&stop.cash.refundCents!==null?
      await exactStopRefundCategories(tx,s.tenant,drawerIds,stop.cash.refundCents):null;
    const split=proof?.receiptCategories[raw.drawerId+':'+raw.receiptId];
    // Item category refund may be assigned only when one exact sold item/variant group exists.
    // Mixed-item refunds are never prorated. Ingredient consumption is not reversed by a refund.
    const itemRefund=refunds===0?0:split&&report.groups.length===1&&split.items+split.tax+split.tip===refunds?split.items:null;
    const net=group.revenue!==null&&itemRefund!==null&&BigInt(itemRefund)<=group.revenue?group.revenue-BigInt(itemRefund):null;
    const components=group.costComponents&&group.costComponents.every(c=>c.sourceRef&&c.purchaseDate)?group.costComponents:null;
    const cost=components&&group.cost!==null?group.cost:null;
    const contribution=stop.state==='reviewed'&&net!==null&&cost!==null?net-cost:null;
    const receipt={id:raw.receiptId,drawerId:raw.drawerId,orderId:raw.orderId,stationId:raw.stationId,menuId:raw.menuId,issuedAt:new Date(raw.issuedAt).toISOString(),
      channel:raw.channel,totalCents:raw.paidCents,quote:raw.quote,tenders:raw.tenders};
    return {stopId:s.stop,key,receipt,refunds:raw.refunds,refundCategoryEvidence:split?{itemsCents:split.items,taxCents:split.tax,tipCents:split.tip}:null,
      item:{quantity:group.quantity,name:group.name,variantName:group.variantName,originalCents:group.revenue?.toString()??null,itemRefundCents:itemRefund,
        netCents:net?.toString()??null,ingredientCents:cost?.toString()??null,contributionCents:contribution?.toString()??null,components},
      reviewed:stop.state==='reviewed',reviewBasis:stop.basisDigest};
  });
}
