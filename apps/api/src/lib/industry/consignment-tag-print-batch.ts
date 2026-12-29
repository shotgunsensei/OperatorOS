import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {parseConsignmentMarkdownBatchApply} from './consignment-markdowns.js';
import {parseStockTagSnapshot,validateStockTagSnapshot} from './consignment-tag-reprint.js';

const slug='consignment',type='industry_v1:stock_item';
type Choice=NonNullable<ReturnType<typeof parseStockTagSnapshot>>&{askingCents?:number};
const cents=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=1&&value<=99_999_999;
type Stock=Parameters<typeof validateStockTagSnapshot>[1][number];
const normalized=(sku:string)=>sku.trim().toUpperCase();
export function parseFloorPrintBatch(raw:unknown):Choice[]|null{
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||![2,3].includes(Object.keys(raw).length))return null;
  const {selection,reviewed,format}=raw as Record<string,unknown>;
  if(Object.keys(raw).length===3&&(!Object.hasOwn(raw,'format')||(format!=='standard'&&format!=='letter')))return null;
  if(reviewed!==true||!Array.isArray(selection)||selection.length<2||selection.length>(format==='letter'?12:8))return null;
  const chosen:Choice[]=[],keys=new Set<string>(),ids=new Set<string>();
  for(const line of selection){
    if(!line||typeof line!=='object'||Array.isArray(line))return null;
    const rawLine=line as Record<string,unknown>,priced=Object.hasOwn(rawLine,'askingCents');
    const {askingCents,...tag}=rawLine;
    if(priced&&!cents(askingCents))return null;
    const item=parseStockTagSnapshot(tag);
    // All Code 39 symbols have the same module count; 20 fit the existing
    // 4×2 geometry. The shared browser renderer independently rechecks.
    if(!item||item.markdownApplicationId||!(format==='standard'?/^[A-Z0-9. $/+%\-]{1,32}$/:/^[A-Z0-9. $/+%\-]{1,20}$/).test(normalized(item.sku))||ids.has(item.id)||keys.has(normalized(item.sku)))return null;
    ids.add(item.id);keys.add(normalized(item.sku));chosen.push(cents(askingCents)?{...item,askingCents}:item);
  }
  // Old UI can still send its legacy all-tag selection during rollout; never accept a partial price review.
  return chosen.every(line=>line.askingCents!==undefined)||(format!=='letter'&&chosen.every(line=>line.askingCents===undefined))?chosen:null;
}
export function floorPrintBatch(selection:Choice[],rows:ReadonlyArray<Stock>){
  if(rows.length!==selection.length)return null;
  const lines=[];
  for(const input of selection){
    const matches=rows.filter(row=>typeof row.data.sku==='string'&&normalized(row.data.sku)===normalized(input.sku));
    const checked=validateStockTagSnapshot(input,matches);
    if(!checked||matches[0].status!=='on_floor'||(input.askingCents!==undefined&&checked.askingCents!==input.askingCents))return null;
    const title=checked.title.replace(/[\x00-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim().slice(0,42);
    if(!title)return null;
    lines.push({...checked,title});
  }
  return lines;
}
export function registerConsignmentTagPrintBatch(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  // Applied price campaigns create the actual replacement floor labels from their
  // exact immutable application chain, not a generic current-price selection.
  app.post('/v1/modules/consignment/industry-operations/markdown-replacement-labels',{
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096,
  },async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'Manager access required.'});
    const input=request.body as Record<string,unknown>|null,uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==5||!uuid(input.batchId)||!uuid(input.applicationId)||input.applicationVersion!==1||input.reviewed!==true||!['thermal','standard','letter','wide128'].includes(String(input.format)))return reply.code(400).send({error:'Choose the original applied markdown campaign and label format.'});
    const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext,scope=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
    try{
      const result=await db.transaction(async tx=>{
        const appliedRows=await tx.select().from(items).where(and(...scope,eq(items.itemType,'industry_v1:markdown_batch_application'),sql`${items.data}->>'batchId'=${String(input.batchId)}`)).limit(2),applied=appliedRows[0];
        const [batch]=await tx.select().from(items).where(and(...scope,eq(items.itemType,'industry_v1:markdown_batch_plan'),eq(items.id,String(input.batchId)),eq(items.status,'scheduled'))).limit(1);
        if(appliedRows.length!==1||!applied||applied.id!==input.applicationId||applied.status!=='applied'||!batch||applied.version!==1||batch.version!==1||applied.data.batchId!==batch.id||applied.data.expectedBatchVersion!==batch.version||applied.data.expectedLines!==batch.data.lines||applied.data.expectedPlanIds!==batch.data.planIds||applied.data.reference!==batch.data.reference||applied.data.effectiveOn!==batch.data.effectiveOn||typeof applied.data.appliedOn!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(applied.data.appliedOn)||!Number.isFinite(Date.parse(applied.data.appliedOn+'T00:00:00Z'))||new Date(applied.data.appliedOn+'T00:00:00Z').toISOString().slice(0,10)!==applied.data.appliedOn||applied.data.appliedOn<String(batch.data.effectiveOn))return null;
        const command=parseConsignmentMarkdownBatchApply({batchId:batch.id,expectedBatchVersion:batch.version,requestId:applied.data.requestId,effectiveOn:batch.data.effectiveOn,reference:batch.data.reference,expectedLines:batch.data.lines,expectedPlanIds:batch.data.planIds,reviewed:true});
        const plans=JSON.parse(String(command.expectedPlanIds)) as string[],expected=JSON.parse(String(command.expectedLines)) as Array<Record<string,unknown>>,events=JSON.parse(String(applied.data.applicationIds)) as unknown[];
        if(!Array.isArray(events)||events.length!==plans.length||!events.every(uuid)||new Set(events).size!==events.length)return null;const lines=[];
        for(const [i,planId] of plans.entries()){
          const l=expected[i],[plan]=await tx.select().from(items).where(and(...scope,eq(items.itemType,'industry_v1:markdown_plan'),eq(items.id,planId))).limit(1);
          const terminal=await tx.select().from(items).where(and(...scope,inArray(items.itemType,['industry_v1:markdown_application','industry_v1:markdown_withdrawal']),sql`${items.data}->>'planId'=${planId}`)).limit(2),event=terminal[0];
          if(!plan||plan.version!==1||plan.status!=='scheduled'||plan.createdByUserId!==batch.createdByUserId||!Object.entries(l).every(([k,v])=>plan.data[k]===v)||plan.data.reference!==String(batch.data.reference)+'/'+(i+1)||plan.data.effectiveOn!==batch.data.effectiveOn||plan.data.reason!==batch.data.reason||terminal.length!==1||!event||event.id!==events[i]||event.itemType!=='industry_v1:markdown_application'||event.status!=='applied'||event.version!==1||event.createdByUserId!==applied.createdByUserId||event.data.stockId!==l.stockId||event.data.oldCents!==l.oldCents||event.data.newCents!==l.newCents||event.data.priorVersion!==l.expectedVersion||event.data.newVersion!==Number(l.expectedVersion)+1||event.data.reference!==plan.data.reference||event.data.appliedOn!==applied.data.appliedOn||typeof plan.data.sku!=='string')return null;
          const sku=plan.data.sku;if(input.format==='wide128'?(!/^[\x20-\x7e]{1,48}$/.test(sku)||sku.trim()!==sku):!(input.format==='standard'?/^[A-Z0-9. $/+%\-]{1,32}$/:/^[A-Z0-9. $/+%\-]{1,20}$/).test(normalized(sku)))return null;
          const rows=await tx.select().from(items).where(and(...scope,inArray(items.itemType,[type,'industry_v1:owned_stock_item']),sql`upper(regexp_replace(${items.data}->>'sku','^[[:space:]]+|[[:space:]]+$','','g'))=${normalized(sku)}`)).limit(2);
          if(rows.length!==1||rows[0].itemType!==type)return null;
          const tag=validateStockTagSnapshot({id:String(l.stockId),version:Number(l.expectedVersion)+1,sku,markdownApplicationId:event.id},rows,event.data);
          if(!tag||tag.askingCents!==l.newCents)return null;lines.push({...tag,applicationId:event.id});
        }
        if(new Set(lines.map(l=>normalized(l.sku))).size!==lines.length)return null;
        return {batchId:batch.id,applicationId:applied.id,applicationVersion:applied.version,format:input.format,lines};
      },{isolationLevel:'repeatable read',accessMode:'read only'});
      return result??reply.code(409).send({error:'Original campaign evidence or at least one current floor tag/price changed. No campaign labels were prepared.'});
    }catch{return reply.code(409).send({error:'Exact current replacement label evidence could not be verified.'});}
  });
  app.post('/v1/modules/consignment/industry-operations/tag-print-batch',{
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096,
  },async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'A manager must review this floor tag batch.'});
    const selected=parseFloorPrintBatch(request.body);
    if(!selected)return reply.code(400).send({error:'Review two to eight distinct exact floor tags (up to twelve for Letter cut-sheets) that fit the selected format.'});
    const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
    const key=sql<string>`upper(regexp_replace(${items.data}->>'sku','^[[:space:]]+|[[:space:]]+$','','g'))`;
    // A single SELECT produces one tenant-scoped snapshot. Include retained
    // sold/held/received rows so indistinguishable historical tags block it.
    const rows=await db.select({id:items.id,version:items.version,title:items.title,status:items.status,data:items.data,itemType:items.itemType})
      .from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),inArray(items.itemType,[type,'industry_v1:owned_stock_item']),isNull(items.deletedAt),
        inArray(key,selected.map(line=>normalized(line.sku))))).limit(selected.length+1);
    const lines=rows.every(r=>r.itemType===type)?floorPrintBatch(selected,rows):null;
    if(!lines)return reply.code(409).send({error:'At least one original floor tag or reviewed price is stale, ambiguous, missing, or no longer on the floor. Nothing was printed.'});
    return {lines};
  });
}
