import {consignmentCheckoutPricing} from "@operatoros/sdk/consignment-checkout-pricing";
import type {FastifyInstance} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../db.js';
import {moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {consignmentContract,readConsignmentCheckoutLines,validateRecordedConsignmentTender} from '../lib/industry/consignment.js';
import {consignmentCheckoutRecoveryReceipt} from '../lib/industry/consignment-checkout.js';

const moduleSlug='consignment',receiptType='industry_v1:recorded_cart';
type Data=typeof items.$inferSelect.data;

export function registerConsignmentCheckoutRecovery(app:FastifyInstance){
  app.post('/v1/modules/consignment/industry-operations/checkout-recovery',{
    preHandler:[requireTenantMember,requireTenantModuleAccess(moduleSlug),requireTenantModuleWriteAccess],bodyLimit:4096,
  },async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    let data:Data;
    try{
      data=consignmentContract.recorded_cart.parse(request.body);
      validateRecordedConsignmentTender(data,consignmentCheckoutPricing(readConsignmentCheckoutLines(data.itemRefs),data.pricingReview).proceedsCents);
    }catch{return reply.code(400).send({error:'Original checkout details did not validate. Verify the external tender independently.'});}
    const {tenantContext,user}=request as unknown as {tenantContext:{tenantId:string};user:{id:string}};
    // POST carries the transient reference privately in the body; this action only reads.
    const rows=await db.select({id:items.id,status:items.status,createdByUserId:items.createdByUserId,data:items.data}).from(items)
      .where(and(eq(items.tenantId,tenantContext.tenantId),eq(items.moduleSlug,moduleSlug),isNull(items.deletedAt),
        eq(items.itemType,receiptType),sql`lower(${items.data}->>'tenderReference')=lower(${data.tenderReference})`)).limit(2);
    const receipt=consignmentCheckoutRecoveryReceipt(rows,user.id,data);
    return receipt??reply.code(404).send({error:'The exact original receipt could not be confirmed. Do not take another tender.'});
  });
}
