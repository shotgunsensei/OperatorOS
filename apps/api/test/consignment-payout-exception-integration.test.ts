import assert from 'node:assert/strict';
import test from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {registerConsignmentPayoutException} from '../src/lib/industry/consignment-payout-exception.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

const scope='/v1/modules/consignment/industry-operations';
test('signed large closed payout exception seals immutable evidence with a distinct manager',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET||='consignment-payout-exception-disposable-only';
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  let app:import('fastify').FastifyInstance|undefined,moduleId:string|undefined;
  try{
    for(let i=0;i<4;i++)people.push(await createTestUser());
    const [owner,reviewer,staff,outsider]=people,tenant=owner.currentTenantId;
    const mod=await createTestModule('consignment');moduleId=mod.id;
    await db.insert(tenantModules).values([owner,outsider].map(u=>({tenantId:u.currentTenantId,moduleId:mod.id,
      status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
    await db.insert(tenantUsers).values([reviewer,staff].map(u=>({tenantId:tenant,userId:u.id,role:'member' as const})));
    await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:reviewer.id,moduleId:mod.id,accessLevel:'manager'},
      {tenantId:tenant,userId:staff.id,moduleId:mod.id,accessLevel:'user'}]);
    const Fastify=(await import('fastify')).default,cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../src/lib/auth.js');
    const {registerModuleShellRoutes}=await import('../src/routes/module-shell-routes.js');
    app=Fastify();await app.register(cookie);await registerModuleShellRoutes(app);
    if(!app.hasRoute({method:'GET',url:scope+'/payout-exceptions/:id'})){
      registerConsignmentPayoutException(app,request=>{
        const r=request as {tenantModuleAccessLevel?:string;tenantContext:{role?:string}};
        return r.tenantModuleAccessLevel==='manager'||r.tenantModuleAccessLevel==='user'&&['admin','owner'].includes(r.tenantContext.role??'');
      },async(tx,tenantId)=>{await tx.execute((await import('drizzle-orm')).sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':consignment'},0))`);});
    }
    await app.ready();
    const call=(method:'GET'|'POST'|'PATCH',url:string,payload?:object,user=owner,target=tenant)=>app!.inject({
      method,url,payload,headers:{'x-tenant-id':target,authorization:'Bearer '+signToken({
        userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
      })},
    });
    const actual=async(kind:string,data:object)=>{
      const result=await call('POST',scope,{kind,title:'Synthetic payout exception fixture',data});
      assert.equal(result.statusCode,201,result.body);return result.json();
    };
    const seller=await actual('consignor',{reference:'SYNTH-PAYOUT-EXCEPTION'}),
      single=await actual('consignor',{reference:'SYNTH-PAYOUT-SUPPORTED'});
    const previous=new Date();previous.setUTCDate(1);previous.setUTCMonth(previous.getUTCMonth()-1);
    const month=previous.toISOString().slice(0,7),date=month+'-05';
    const seed=(consignorId:string,sku:string)=>({tenantId:tenant,createdByUserId:owner.id,moduleSlug:'consignment',
      itemType:'industry_v1:stock_item',title:'Synthetic payout fixture stock',status:'sold',
      data:{consignorId,sku,saleCents:1001,saleDate:date,consignorShareBps:6000,settledDate:null,settlementReference:null}});
    await db.insert(moduleWorkflowItems).values([...Array.from({length:25},(_,i)=>seed(seller.id,'LARGE-'+i)),seed(single.id,'SINGLE')]);
    const close=await actual('period_statement',{consignorId:seller.id,month});
    const validClose=await actual('period_statement',{consignorId:single.id,month});
    const path=scope+'/payout-exceptions/'+close.id+'?version='+close.version;
    const postPath=path.split('?')[0];
    const original=async()=>db.select().from(moduleWorkflowItems).where(and(
      eq(moduleWorkflowItems.tenantId,tenant),eq(moduleWorkflowItems.moduleSlug,'consignment')));
    const pointInTime=()=>original().then(rows=>rows.sort((a,b)=>a.id.localeCompare(b.id)));
    const before=await pointInTime();
    assert.equal((await call('GET',path,undefined,staff)).statusCode,403);
    assert.equal((await call('GET',path,undefined,outsider,outsider.currentTenantId)).statusCode,404);
    const loaded=await call('GET',path);
    assert.equal(loaded.statusCode,200,loaded.body);assert.equal(loaded.headers['cache-control'],'private, no-store');
    const witness=loaded.json().witness;
    assert.deepEqual(witness.reasons,['above_worksheet_limit']);
    assert.equal(witness.retainedUnpaidCandidates,25);assert.equal(witness.closingCents,undefined);
    const valid=await call('GET',scope+'/payout-exceptions/'+validClose.id+'?version='+validClose.version);
    assert.deepEqual(valid.json().witness.reasons,[]);
    const prepare={action:'prepare',statementVersion:close.version,fingerprint:witness.fingerprint,packetId:null,reviewed:true};
    const validPrepare={...prepare,fingerprint:valid.json().witness.fingerprint};
    assert.equal((await call('POST',scope+'/payout-exceptions/'+validClose.id,validPrepare)).statusCode,409);
    assert.equal((await call('POST',postPath,{...prepare,fingerprint:'0'.repeat(64)})).statusCode,409);
    assert.equal((await call('POST',postPath,{...prepare,paidCents:15025})).statusCode,400);
    const sealed=await Promise.all([call('POST',postPath,prepare),call('POST',postPath,prepare)]);
    assert.deepEqual(sealed.map(r=>r.statusCode).sort(),[200,201],sealed.map(r=>r.body).join(' '));
    const packet=sealed[0].json();assert.equal(packet.id,sealed[1].json().id);assert.equal(packet.canConfirm,false);
    assert.equal((await call('GET',path,undefined,reviewer)).json().packet.canConfirm,true);
    const confirm={...prepare,action:'confirm',packetId:packet.id};
    assert.equal((await call('POST',postPath,confirm)).statusCode,409);
    assert.equal((await call('POST',postPath,confirm,staff)).statusCode,403);
    assert.equal((await call('POST',postPath,{...confirm,fingerprint:'e'.repeat(64)},reviewer)).statusCode,409);
    const confirmed=await Promise.all([call('POST',postPath,confirm,reviewer),call('POST',postPath,confirm,reviewer)]);
    assert.deepEqual(confirmed.map(r=>r.statusCode).sort(),[200,201],confirmed.map(r=>r.body).join(' '));
    assert.deepEqual(confirmed[0].json().confirmation,confirmed[1].json().confirmation);
    assert.equal((await call('PATCH',scope+'/'+packet.id,{expectedVersion:1,title:'Rewrite'})).statusCode,404);
    assert.deepEqual(await pointInTime(),before);
  }finally{
    await app?.close();
    const ids=people.map(u=>u.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId,ids));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));
    }
    if(people[0])await db.delete(tenantUsers).where(and(
      eq(tenantUsers.tenantId,people[0].currentTenantId),inArray(tenantUsers.userId,people.slice(1).map(u=>u.id))));
    for(const u of people)await cleanupUser(u.id);
    if(moduleId)await cleanupModule(moduleId);
  }
});
