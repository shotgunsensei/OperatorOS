import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as rows} from '../../schema.js';

type Data=Record<string,string|number|boolean|null>;
type Item=typeof rows.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];

// The shared route already holds the tenant/module lock. Every usage change and
// adjustment is validated in that transaction against the same recorded facts.
export async function enforcePetPackage({tx,tenantId,kind,next,current,badState,notFound}:{
  tx:Tx;tenantId:string;kind:string;next:{status:string;data:Data};current?:Item;
  badState(message:string):Error;notFound():Error;
}){
  if((kind!=='service_booking'||!next.data.packageId)&&kind!=='package_adjustment')return;
  const scope=(type:string)=>and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,'pet-service-manager'),isNull(rows.deletedAt),
    eq(rows.itemType,'industry_v1:'+type));
  const byId=async(type:string,id:unknown)=>{
    if(typeof id!=='string')throw notFound();
    const [row]=await tx.select({id:rows.id,data:rows.data,status:rows.status}).from(rows).where(and(scope(type),eq(rows.id,id))).limit(1);
    if(!row)throw notFound();
    return row;
  };
  const pack=await byId('visit_package',next.data.packageId);
  const child=sql`${rows.data}->>'packageId'=${pack.id}`;
  async function available(){
    const [balance]=await tx.select({n:sql<number>`count(*)::int`}).from(rows).where(and(scope('service_booking'),child,
      sql`(${rows.status} in ('booked','arrived','completed') or
        (${rows.status}='no_show' and ${pack.data.noShowPolicy==='consume'}::boolean))`));
    const [compensation]=await tx.select({n:sql<number>`coalesce(sum(case when ${rows.data}->>'action'='restore' then 1
      when ${rows.data}->>'action'='reverse' then -1 else 0 end),0)::int`}).from(rows).where(and(scope('package_adjustment'),child));
    return Number(pack.data.credits)+compensation.n-balance.n;
  }
  if(kind==='service_booking'){
    if(pack.data.petId!==next.data.petId)throw badState('This package does not belong to the selected pet.');
    if(pack.data.serviceType&&['booked','arrived'].includes(next.status)){
      if(pack.data.serviceType!==next.data.serviceType)throw badState('This package does not cover the selected service category.');
      const date=String(next.data.date);
      if(date<String(pack.data.validFrom)||date>String(pack.data.validThrough))throw badState('This appointment is outside the package’s service dates.');
    }
    if(!current&&await available()<1)throw badState('No available visits remain on this package. Choose another package or book without one.');
    return;
  }
  const visit=await byId('service_booking',next.data.visitId);
  if(visit.data.packageId!==pack.id||visit.data.petId!==pack.data.petId||!(visit.status==='completed'||
    (visit.status==='no_show'&&pack.data.noShowPolicy==='consume')))
    throw badState('Only a visit that used a credit on this package can be adjusted.');
  const history=await tx.select({data:rows.data}).from(rows)
    .where(and(scope('package_adjustment'),child,sql`${rows.data}->>'visitId'=${visit.id}`));
  if(history.some(row=>row.data.action===next.data.action))throw badState('That adjustment was already recorded for this visit.');
  if(next.data.action==='reverse'){
    if(!history.some(row=>row.data.action==='restore'))throw badState('Restore the visit credit before recording a reversal.');
    if(await available()<1)throw badState('There are no unspent credits to reverse. This record and existing bookings were not changed.');
  }
}
