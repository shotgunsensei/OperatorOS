import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed Pet invoice preserves exact external evidence only and rejects impossible or unscoped history',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET||='isolated-pet-parent-pilot-test';
  const [{default:fastify},{default:cookie},{signToken},{registerIndustryOperationsRoutes}]=
    await Promise.all([import('fastify'),import('@fastify/cookie'),import('../src/lib/auth.js'),
      import('../src/routes/industry-operations-routes.js')]);
  const app=fastify();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  const create=async()=>{const user=await createTestUser();people.push(user);return user;};
  let moduleId:string|undefined;
  try{
    const [manager,member,outsider]=await Promise.all([create(),create(),create()]);
    const tenantId=manager.currentTenantId;
    const module=await createTestModule('pet-service-manager');
    moduleId=module.id;
    await db.insert(tenantModules).values([
      {tenantId,moduleId,status:'enabled',source:'admin',allowAllMembers:true},
      {tenantId:outsider.currentTenantId,moduleId,status:'enabled',source:'admin',allowAllMembers:true},
    ]);
    await db.insert(tenantUsers).values({tenantId,userId:member.id,role:'member'});
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    const path='/v1/modules/pet-service-manager/industry-operations';
    const req=(method:'GET'|'POST'|'PATCH',url:string,actor=manager,payload?:Record<string,unknown>,tenant=tenantId)=>
      app.inject({method,url,headers:{'x-tenant-id':tenant,authorization:'Bearer '+
        signToken({userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})},payload});
    const check=(r:{statusCode:number;body:string;json():any},status:number)=>{
      assert.equal(r.statusCode,status,r.body);return r.json();
    };
    const post=(kind:string,data:Record<string,unknown>,title=kind)=>req('POST',path,manager,{kind,data,title});
    const mkHouse=async()=>check(await post('household',{handoff:''}),201).id;
    const mkPet=async(householdId:string)=>check(await post('pet_profile',{householdId,species:'Dog',handling:''}),201).id;
    const date=new Date(Date.now()-10*86400000).toISOString().slice(0,10);
    const yesterday=new Date(Date.now()-86400000).toISOString().slice(0,10),today=new Date().toISOString().slice(0,10);
    const patch=(row:any,status:string,data?:Record<string,unknown>)=>req('PATCH',path+'/'+row.id,manager,{
      expectedVersion:row.version,status,...(data?{data}:{})});
    const makeInvoice=async(startTime:string)=>{
      const pet=await mkPet(await mkHouse());
      const booked=check(await post('service_booking',{petId:pet,date,startTime,duration:30,staff:'Private staff',
        location:'Private address',instruction:'Private care note',followUp:''}),201);
      const checked=check(await patch(booked,'arrived'),200);
      const done=check(await patch(checked,'completed',{followUp:'Private completion'}),200);
      return check(await post('visit_invoice',{visitId:done.id,lineLabel:'Private line',quantity:1,unitCents:12000,discountCents:2000}),201);
    };
    const draft=await makeInvoice('10:00');
    const payment=(invoice:any=draft,extra:Record<string,unknown>={})=>({invoiceId:invoice.id,invoiceVersion:invoice.version,event:'payment',
      amountCents:6000,externalDate:yesterday,externalReference:'sYnThEtIc-pay-A',sourcePaymentId:null,externalEvidenceVerified:true,...extra});
    const record=(data:Record<string,unknown>,actor=manager,workspace=tenantId)=>req('POST',path,actor,{
      kind:'visit_invoice_evidence',title:'Synthetic historical evidence',data},workspace);
    check(await record(payment()),409);
    const invoice=check(await patch(draft,'approved'),200);
    const foreign=check(await patch(await makeInvoice('12:00'),'approved'),200);
    const input=payment(invoice);
    check(await record(input,member),403);
    check(await record(input,outsider,outsider.currentTenantId),404);
    check(await record({...input,invoiceVersion:invoice.version+1}),409);
    check(await record({...input,externalEvidenceVerified:false}),400);
    check(await record({...input,externalReference:'4111111111111111'}),400);
    check(await record({...input,amountCents:60.01}),400);
    check(await record({...input,externalDate:new Date(Date.now()+86400000).toISOString().slice(0,10)}),409);
    const race=await Promise.all([record(input),record(input)]);
    assert.deepEqual(race.map(r=>r.statusCode).sort(),[201,409]);
    const first=race.find(r=>r.statusCode===201)!.json();
    assert.equal(first.data.amountCents,6000);assert.equal(first.data.sequence,1);
    assert.doesNotMatch(JSON.stringify(first),/sYnThEtIc-pay-A|Private|petName|balance|settled/);
    check(await record(payment(foreign,{externalReference:'synthetic-pay-a'})),409);
    check(await record(payment(invoice,{amountCents:4001,externalReference:'synthetic-cap'})),409);
    const second=check(await record(payment(invoice,{amountCents:4000,externalReference:'synthetic-pay-b'})),201);
    const adjustment=(source:any,event:string,amountCents:number,reference:string,used=invoice,externalDate=today)=>
      payment(used,{event,amountCents,externalReference:reference,sourcePaymentId:source.id,externalDate});
    check(await record(adjustment(first,'refund',100,'synthetic-foreign-adj',foreign)),404);
    check(await record(adjustment(first,'refund',6001,'synthetic-over-refund')),409);
    const refund=check(await record(adjustment(first,'refund',500,'synthetic-refund-a')),201);
    assert.deepEqual([refund.data.sourcePaymentId,refund.data.amountCents,refund.data.sequence],[first.id,500,3]);
    check(await record(adjustment(first,'reversal',6000,'synthetic-partial-reversal')),409);
    const reversal=check(await record(adjustment(second,'reversal',4000,'synthetic-full-reversal')),201);
    assert.deepEqual([reversal.data.sourcePaymentId,reversal.data.amountCents,reversal.data.sequence],[second.id,4000,4]);
    check(await record(adjustment(second,'refund',20,'synthetic-refund-reversed')),409);
    check(await record(adjustment(first,'refund',10,'synthetic-backdated',invoice,yesterday)),409);
    check(await req('PATCH',path+'/'+first.id,manager,{expectedVersion:first.version,title:'Cannot change this evidence'}),400);
    assert.equal(check(await req('GET',path,member),200).records.some((row:any)=>row.kind==='visit_invoice_evidence'),false);
    const [persisted]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,invoice.id));
    assert.deepEqual(persisted.data,invoice.data);
    assert.equal(persisted.version,invoice.version);
    const [source]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,first.id));
    assert.equal(source.data.externalReference,undefined);assert.match(String(source.data.referenceDigest),/^[a-f0-9]{64}$/);
    await db.update(moduleWorkflowItems).set({deletedAt:new Date()}).where(eq(moduleWorkflowItems.id,refund.id));
    check(await record(adjustment(first,'refund',10,'synthetic-tombstone')),409);
  }finally{
    await app.close();
    const tenantIds=people.map(user=>user.currentTenantId);
    if(tenantIds.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,tenantIds));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenantIds));
      if(moduleId)await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,tenantIds),eq(tenantModules.moduleId,moduleId)));
    }
    for(const person of people.reverse())await cleanupUser(person.id);
    if(moduleId)await cleanupModule(moduleId);
  }
});
