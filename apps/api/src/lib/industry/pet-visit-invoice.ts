import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';

type Data=Record<string,string|number|boolean|null>;
type Item=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const scope=(tenantId:string,kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,'pet-service-manager'),
  isNull(items.deletedAt),eq(items.itemType,'industry_v1:'+kind));

export async function enforcePetVisitInvoice({tx,tenantId,next,current,actorId,badState,notFound}:{
  tx:Tx;tenantId:string;next:{status:string;data:Data};current?:Item;actorId:string;
  badState(message:string):Error;notFound():Error;
}){
  if(['invoiceRevision','subtotalCents','totalCents','petName','visitDate','approvedAt','approvedBy']
    .some(key=>next.data[key]!==current?.data[key]))
    throw badState('Invoice amounts, visit evidence and approval details are assigned by the server.');
  if(!current){
    const [booking]=await tx.select({data:items.data,status:items.status}).from(items)
      .where(and(scope(tenantId,'service_booking'),eq(items.id,String(next.data.visitId)))).limit(1);
    if(!booking)throw notFound();
    if(booking.status!=='completed'||booking.data.packageId)throw badState('Use a completed standalone visit that was not covered by a package.');
    const [pet]=await tx.select({title:items.title}).from(items)
      .where(and(scope(tenantId,'pet_profile'),eq(items.id,String(booking.data.petId)))).limit(1);
    if(!pet)throw notFound();
    const [prior]=await tx.select({data:items.data,status:items.status}).from(items)
      .where(and(scope(tenantId,'visit_invoice'),sql`${items.data}->>'visitId'=${next.data.visitId}`))
      .orderBy(sql`(${items.data}->>'invoiceRevision')::int desc`).limit(1);
    if(prior&&prior.status!=='voided')throw badState('This visit already has a draft or approved invoice. A second invoice cannot be created.');
    const subtotal=Number(next.data.unitCents)*Number(next.data.quantity);
    Object.assign(next.data,{invoiceRevision:Number(prior?.data.invoiceRevision??0)+1,subtotalCents:subtotal,
      totalCents:subtotal-Number(next.data.discountCents),petName:pet.title.replace(/[\x00-\x1f\x7f]+/g,' ').trim()||'Pet',visitDate:String(booking.data.date)});
    return;
  }
  if(current.status==='draft'&&next.status==='approved'){
    next.data.approvedAt=new Date().toISOString();
    next.data.approvedBy=actorId;
  }
}
