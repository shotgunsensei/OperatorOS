import {historicalPayoutApprovalMatches} from './consignment-payout-approval.js';
import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess} from '../tenant-auth.js';
import {consignmentContract,validateConsignmentPayoutRecorded} from './consignment.js';
import {consignorPreviewArchive} from './consignment-document-preview.js';

const slug='consignment';
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const positive=(v:unknown,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v<=max;
type Item=typeof items.$inferSelect;

/** Recover only retained immutable history, not current eligibility to record or pay. */
function verifyWorksheet(draft:Item,archive:Item){
  const w=draft.data,s=archive.data,doc=consignorPreviewArchive(s);
  if(draft.status!=='draft'||draft.version!==1||archive.status!=='closed'||archive.version!==1||!doc||
    w.statementId!==archive.id||w.consignorId!==s.consignorId||!uuid(w.consignorId)||w.month!==doc.month||
    w.periodThrough!==doc.periodThrough||w.totalCents!==doc.closingCents||!positive(w.totalCents,2_399_999_976)||
    !positive(w.itemCount,24)||typeof w.worksheetLines!=='string'||w.worksheetLines.length>8000)return false;
  try{
    const lines=JSON.parse(w.worksheetLines);
    if(!Array.isArray(lines)||lines.length!==w.itemCount||lines.some(l=>!l||!uuid(l.id)||typeof l.title!=='string'||
      typeof l.sku!=='string'||!l.sku.trim()||!positive(l.version,2147483646)||!positive(l.consignorCents,99_999_999))||
      new Set(lines.map(l=>l.id)).size!==lines.length||lines.reduce((sum,l)=>sum+l.consignorCents,0)!==w.totalCents)return false;
    return w.fingerprint===createHash('sha256').update(JSON.stringify({statementId:archive.id,lines})).digest('hex');
  }catch{return false;}
}

export function registerConsignmentPayoutReadback(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  app.get('/v1/modules/consignment/industry-operations/payout-readback/:id',{
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug)],
  },async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'Only a manager can check a retained payout receipt.'});
    const {id}=request.params as {id:string};
    if(!uuid(id)||Object.keys(request.query as object).length)return reply.code(400).send({error:'Choose an exact original payout worksheet.'});
    const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
    const none=()=>({status:404 as const,body:{error:'No exact original payout receipt could be confirmed. This does not authorize a repeat payment.'}});
    const mismatch=()=>({status:409 as const,body:{error:'Retained payout evidence conflicts. Review with finance; do not repeat the payout.'}});
    const result=await db.transaction(async tx=>{
      const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
      const [draft]=await tx.select().from(items).where(and(...lane,eq(items.itemType,'industry_v1:payout_worksheet'),eq(items.id,id))).limit(1);
      if(!draft||!uuid(draft.data.statementId))return none();
      const [archive]=await tx.select().from(items).where(and(...lane,eq(items.itemType,'industry_v1:period_statement'),eq(items.id,draft.data.statementId))).limit(1);
      if(!archive||!verifyWorksheet(draft,archive))return mismatch();
      const receipts=await tx.select().from(items).where(and(...lane,eq(items.itemType,'industry_v1:recorded_batch_payout'),
        sql`${items.data}->>'worksheetId' = ${id}`)).limit(2);
      if(!receipts.length)return none();
      if(receipts.length!==1)return mismatch();
      const receipt=receipts[0],r=receipt.data,w=draft.data;
      if(receipt.status!=='recorded'||receipt.version!==1||r.statementId!==archive.id||r.consignorId!==w.consignorId||
        r.itemCount!==w.itemCount||r.worksheetLines!==w.worksheetLines||r.recordedPayoutCents!==w.totalCents)return mismatch();
      try{
        const input=consignmentContract.recorded_batch_payout.parse({worksheetId:r.worksheetId,externalPayoutRef:r.externalPayoutRef,
          externalPaidOn:r.externalPaidOn,externalMethod:r.externalMethod,recordedPayoutCents:r.recordedPayoutCents});
        if(Object.entries(input).some(([key,value])=>r[key]!==value))return mismatch();
        validateConsignmentPayoutRecorded(String(w.periodThrough),String(r.externalPaidOn),new Date().toISOString().slice(0,10),Number(w.totalCents),Number(r.recordedPayoutCents));
      }catch{return mismatch();}
      if(!await historicalPayoutApprovalMatches(tx,tenantId,draft,r))return mismatch();
      const sameRef=await tx.select({id:items.id}).from(items).where(and(...lane,eq(items.itemType,'industry_v1:recorded_batch_payout'),
        sql`lower(${items.data}->>'externalPayoutRef') = lower(${r.externalPayoutRef})`)).limit(2);
      if(sameRef.length!==1||sameRef[0].id!==receipt.id)return mismatch();
      return {status:200 as const,body:{id:receipt.id,tenantId,kind:'recorded_batch_payout',title:receipt.title,status:receipt.status,
        data:receipt.data,version:receipt.version,updatedAt:receipt.updatedAt}};
    },{isolationLevel:'repeatable read',accessMode:'read only'});
    return reply.code(result.status).send(result.body);
  });
}
