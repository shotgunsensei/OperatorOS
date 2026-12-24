import type {FastifyInstance} from 'fastify';
import {createHash} from 'node:crypto';
import {and,asc,desc,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess} from '../tenant-auth.js';
import {consignmentPeriod} from './consignment.js';
import {consignorPreviewArchive} from './consignment-document-preview.js';
import {proveConsignmentRollForward} from './consignment-roll-forward.js';
const slug='consignment',limit=2000;
type Stock={id:string;status:string;title:string;version:number;data:Record<string,unknown>};
type Ref={id:string;version:number};
const isId=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
const isVersion=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=2147483647;
const text=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0;
const cents=(v:unknown,max=99_999_999):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=max;
function day(v:unknown):v is string{
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;
  const date=new Date(v+'T00:00:00Z');
  return Number.isFinite(+date)&&date.toISOString().slice(0,10)===v;
}
function parse(raw:unknown){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==3)return null;
  const {statementId,version,selection}=raw as Record<string,unknown>;
  if(!isId(statementId)||!isVersion(version)||!Array.isArray(selection)||selection.length>24||
    !selection.every((r:Ref)=>r&&typeof r==='object'&&Object.keys(r).length===2&&isId(r.id)&&isVersion(r.version))||
    new Set(selection.map(r=>r.id)).size!==selection.length)return null;
  return {statementId,version,selection:selection as Ref[]};
}
export function reviewPayoutSubset(rows:Stock[],through:string,today:string,closingCents:number,selection:Ref[]){
  if(!Number.isSafeInteger(closingCents))return null;
  const open:Array<{id:string;version:number;title:string;sku:string;shareCents:number}>=[];
  let openCents=0,recordedAfterCents=0,reversedAfterCents=0,unresolvedCount=0;
  for(const item of rows){
    const d=item.data;
    if(!day(d.saleDate)||d.saleDate>today){unresolvedCount++;continue;}
    if(d.saleDate>through)continue;
    if(!cents(d.saleCents)||d.saleCents<1||!cents(d.consignorShareBps,10000)){unresolvedCount++;continue;}
    const share=Math.floor((d.saleCents*d.consignorShareBps+5000)/10000);
    if(item.status==='sold'){
      if(!text(d.sku)||d.settledDate!=null||d.settlementReference!=null){unresolvedCount++;continue;}
      if(share===0)continue;
      open.push({id:item.id,version:item.version,title:item.title,sku:d.sku,shareCents:share});
      openCents+=share;
    }else if(item.status==='settled'){
      if(!day(d.settledDate)||d.settledDate<d.saleDate||d.settledDate>today||!text(d.settlementReference)){
        unresolvedCount++;continue;
      }
      if(d.settledDate>through)recordedAfterCents+=share;
    }else if(item.status==='sale_returned'){
      if(!day(d.returnDate)||d.returnDate<d.saleDate||d.returnDate>today||d.refundedItemCents!==d.saleCents||
        d.returnConsignorCents!==share||!text(d.saleReceiptReference)||!text(d.refundReceiptReference)){
        unresolvedCount++;continue;
      }
      if(d.returnDate>through)reversedAfterCents+=share;
    }else unresolvedCount++;
  }
  const chosen=selection.map(p=>open.find(r=>r.id===p.id&&r.version===p.version));
  if(chosen.some(r=>!r))return null;
  const selectedCents=chosen.reduce((total,r)=>total+(r?.shareCents??0),0);
  const unreconciledCents=closingCents-openCents-recordedAfterCents-reversedAfterCents;
  if(!Number.isSafeInteger(unreconciledCents))return null;
  return {lines:open,totals:{closingCents,openCents,selectedCents,leftCents:openCents-selectedCents,
    recordedAfterCents,reversedAfterCents,unreconciledCents,unresolvedCount}};
}
type BatchPin={statementId:string;version:number;sourceDigest:string};
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function parseBatch(raw:unknown){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(k=>!['statements','expectedSnapshot'].includes(k)))return null;
  const {statements,expectedSnapshot}=raw as Record<string,unknown>;
  if(!Array.isArray(statements)||statements.length<2||statements.length>8||
    (expectedSnapshot!==undefined&&!hash(expectedSnapshot))||
    !statements.every((p:BatchPin)=>p&&typeof p==='object'&&Object.keys(p).length===3&&
      isId(p.statementId)&&isVersion(p.version)&&hash(p.sourceDigest))||
    new Set(statements.map((p:BatchPin)=>p.statementId)).size!==statements.length)return null;
  return {statements:[...statements as BatchPin[]].sort((a,b)=>a.statementId.localeCompare(b.statementId)),expectedSnapshot};
}

/** Atomic review, never a payout command or all-shop balance. Only identified
 * unpaid sale shares belonging to the exact selected closed periods qualify.
 * Corrections, incomplete sources and ambiguous latest archives deliberately
 * withhold the whole packet rather than netting or estimating across parties. */
function registerBatchPayoutReview(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  app.post('/v1/modules/consignment/industry-operations/payout-batch-review',{
    bodyLimit:4096,
    onRequest:async(_request,reply)=>{reply.header('Cache-Control','private, no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug)],
  },async(request,reply)=>{
    const {tenantContext:ctx}=(request as unknown as {tenantContext:{tenantId:string;viaPlatformRole?:boolean;membershipRole?:string}});
    if(!hasManagerAccess(request)||ctx.viaPlatformRole||!['owner','admin','member'].includes(ctx.membershipRole??''))
      return reply.code(403).send({error:'This internal payout review requires shop manager access.'});
    const input=parseBatch(request.body);
    if(!input)return reply.code(400).send({error:'Select 2–8 distinct exact archived statements and an optional verified snapshot.'});
    const tenantId=ctx.tenantId,today=new Date().toISOString().slice(0,10);
    const missing=()=>({ok:false as const,code:404 as const,error:'One or more selected statements are unavailable. No amounts returned.'});
    const hold=()=>({ok:false as const,code:409 as const,error:'Selected archives, retained shares, or corrections changed or require finance review. No amounts returned.'});
    try{
      const outcome=await db.transaction(async tx=>{
        const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
        const closed=[...lane,eq(items.itemType,'industry_v1:period_statement'),eq(items.status,'closed')];
        const parties=new Set<string>();
        const rows:Array<{
          statementId:string;version:number;sourceDigest:string;consignorId:string;consignorLabel:string;month:string;periodThrough:string;
          openingCents:number;salePayableCents:number;recordedPaidCents:number;recordedReturnCents:number;adjustmentCents:number;closingCents:number;
          unpaidCents:number;paidAfterCents:number;reversedAfterCents:number;openItemCount:number;
        }>=[];
        const sourcePins:Array<{statementId:string;partyVersion:number;priorId:string|null;sourceDigest:string;currentEvidenceDigest:string}>=[];
        let combined=BigInt(0),retainedCount=0;
        for(const pin of input.statements){
          const [archive]=await tx.select().from(items).where(and(...closed,eq(items.id,pin.statementId))).limit(1);
          if(!archive)return missing();
          const doc=consignorPreviewArchive(archive.data),consignorId=archive.data.consignorId;
          if(!doc||!/^20\d{2}-/.test(doc.month)||!isId(consignorId)||parties.has(consignorId)||
            archive.version!==1||archive.version!==pin.version||archive.data.sourceDigest!==pin.sourceDigest||doc.periodThrough>=today)return hold();
          parties.add(consignorId);
          const [partyRow]=await tx.select({id:items.id,version:items.version}).from(items)
            .where(and(...lane,eq(items.itemType,'industry_v1:consignor'),eq(items.status,'active'),eq(items.id,consignorId))).limit(1);
          if(!partyRow)return hold();
          const party=sql`${items.data}->>'consignorId' = ${consignorId}`;
          const [latest,next]=await tx.select({id:items.id,through:sql<string>`${items.data}->>'periodThrough'`})
            .from(items).where(and(...closed,party)).orderBy(desc(sql`${items.data}->>'periodThrough'`),asc(items.id)).limit(2);
          if(!latest||latest.id!==archive.id||(next&&next.through===latest.through))return hold();
          const {start,through}=consignmentPeriod(doc.month);
          if(through!==doc.periodThrough)return hold();
          const previous=new Date(Date.parse(start)-86_400_000).toISOString().slice(0,7);
          const priors=await tx.select({id:items.id,closingCents:sql<unknown>`${items.data}->'closingCents'`}).from(items)
            .where(and(...closed,party,sql`${items.data}->>'month' = ${previous}`)).limit(2);
          if(priors.length>1)return hold();
          // Existing correction policy requires separate finance review. A
          // correction from any period cannot silently become payable cash.
          const [correction]=await tx.select({id:items.id}).from(items).where(and(
            ...lane,party,eq(items.itemType,'industry_v1:period_adjustment'))).limit(1);
          if(correction)return hold();
          const ledger=await tx.select({id:items.id,status:items.status,title:items.title,version:items.version,data:items.data}).from(items)
            .where(and(...lane,party,eq(items.itemType,'industry_v1:stock_item'),inArray(items.status,['sold','settled','sale_returned'])))
            .orderBy(asc(items.id)).limit(limit+1);
          retainedCount+=ledger.length;
          if(ledger.length>limit||retainedCount>10_000)return hold();
          const archivedLedger=ledger.filter(row=>typeof row.data.saleDate==='string'&&row.data.saleDate<=through);
          const proof=proveConsignmentRollForward({tenantId,consignorId},archive.data,archivedLedger,[],priors[0],0);
          const current=reviewPayoutSubset(ledger,through,today,doc.closingCents,[]);
          if(!proof.verified||!current||current.totals.unresolvedCount!==0||current.totals.unreconciledCents!==0||doc.closingCents<0||
            !Number.isSafeInteger(current.totals.openCents)||current.totals.openCents<0)return hold();
          const {openCents,recordedAfterCents,reversedAfterCents}=current.totals;
          combined+=BigInt(openCents);
          if(combined>BigInt(Number.MAX_SAFE_INTEGER))return hold();
          // Digest the exact retained row states inside the same transaction;
          // only the digest and aggregate facts leave the server, never raw
          // item/settlement references, titles, notes or contact details.
          const currentEvidenceDigest=createHash('sha256').update(JSON.stringify(ledger)).digest('hex');
          sourcePins.push({statementId:archive.id,partyVersion:partyRow.version,priorId:priors[0]?.id??null,
            sourceDigest:pin.sourceDigest,currentEvidenceDigest});
          rows.push({statementId:archive.id,version:archive.version,sourceDigest:pin.sourceDigest,consignorId,
            consignorLabel:doc.name,month:doc.month,periodThrough:through,openingCents:doc.openingCents,salePayableCents:doc.salePayableCents,
            recordedPaidCents:doc.recordedPaidCents,recordedReturnCents:doc.recordedReturnCents,adjustmentCents:doc.adjustmentCents,
            closingCents:doc.closingCents,unpaidCents:openCents,paidAfterCents:recordedAfterCents,reversedAfterCents,openItemCount:current.lines.length});
        }
        const totalUnpaidCents=Number(combined);
        const snapshot=createHash('sha256').update(JSON.stringify({tenantId,asOf:today,rows,sourcePins,totalUnpaidCents})).digest('hex');
        if(input.expectedSnapshot!==undefined&&input.expectedSnapshot!==snapshot)return hold();
        return {ok:true as const,result:{tenantId,asOf:today,snapshot,rows,totalUnpaidCents,disposition:'review-only'}};
      },{isolationLevel:'repeatable read',accessMode:'read only'});
      return outcome.ok?outcome.result:reply.code(outcome.code).send({error:outcome.error});
    }catch{
      request.log.error('Consignment multi-consignor review unavailable');
      return reply.code(503).send({error:'The exact payout review is temporarily unavailable. No amounts returned.'});
    }
  });
}

export function registerConsignmentPayoutSubset(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  registerBatchPayoutReview(app,hasManagerAccess);
  app.post('/v1/modules/consignment/industry-operations/payout-subset-preview',
    {preHandler:[requireTenantMember,requireTenantModuleAccess(slug)],bodyLimit:4096},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'A manager must review the payout subset.'});
    const input=parse(request.body);
    if(!input)return reply.code(400).send({error:'Choose a closed statement and at most 24 distinct exact stock versions.'});
    const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
    const loaded=await db.transaction(async tx=>{
      const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
      const statementLane=[...lane,eq(items.itemType,'industry_v1:period_statement'),eq(items.status,'closed')];
      const [archive]=await tx.select().from(items).where(and(...statementLane,eq(items.id,input.statementId))).limit(1);
      if(!archive)return {ok:false as const,code:404 as const,error:'Closed statement unavailable.'};
      const {consignorId,periodThrough,closingCents,sourceDigest}=archive.data;
      const today=new Date().toISOString().slice(0,10);
      if(archive.version!==input.version||!isId(consignorId)||!day(periodThrough)||periodThrough>=today||
        typeof closingCents!=='number'||!Number.isSafeInteger(closingCents)||typeof sourceDigest!=='string'||!/^[a-f0-9]{64}$/.test(sourceDigest))
        return {ok:false as const,code:409 as const,error:'This exact closed statement cannot be verified for review.'};
      const party=sql`${items.data}->>'consignorId' = ${consignorId}`;
      const [latest,next]=await tx.select({id:items.id,through:sql<string>`${items.data}->>'periodThrough'`})
        .from(items).where(and(...statementLane,party)).orderBy(desc(sql`${items.data}->>'periodThrough'`)).limit(2);
      if(latest&&next&&latest.through===next.through)
        return {ok:false as const,code:409 as const,error:'The latest closed statement is ambiguous. Review the archive before preparing a payout.'};
      if(latest?.id!==archive.id)return {ok:false as const,code:409 as const,error:'Choose the most recent closed statement for this consignor.'};
      const rows=await tx.select({id:items.id,status:items.status,title:items.title,version:items.version,data:items.data}).from(items)
        .where(and(...lane,eq(items.itemType,'industry_v1:stock_item'),party,inArray(items.status,['sold','settled','sale_returned'])))
        .orderBy(desc(items.updatedAt)).limit(limit+1);
      if(rows.length>limit)return {ok:false as const,code:409 as const,error:'Retained sale history exceeds this review cap. No partial totals were returned.'};
      const reviewed=reviewPayoutSubset(rows,periodThrough,today,closingCents,input.selection);
      if(!reviewed)return {ok:false as const,code:409 as const,error:'One or more selected items changed or are not still unpaid. Reload the review.'};
      return {ok:true as const,result:{statementId:archive.id,version:archive.version,periodThrough,
        selectedIds:input.selection.map(line=>line.id),...reviewed}};
    },{isolationLevel:'repeatable read',accessMode:'read only'});
    return !loaded.ok?reply.code(loaded.code).send({error:loaded.error}):loaded.result;
  });
}
