import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { db } from '../src/db.js';
import { activityFeed, modules, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

const slugs=['consignment','hoa-property-management'] as const;
const root='/v1/modules/';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;
type Payload=Record<string,unknown>;
type IndustryRow={id:string;status:string;version:number;data:Record<string,unknown>};

test('consignment and property workflows persist, reject tenant crossover and preserve the legacy lane', async () => {
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'industry-consignment-property-disposable-test-only';
  const actors:FixtureUser[]=[];
  const addedModules:string[]=[];
  const tenantIds:string[]=[];
  let app:FastifyInstance|undefined;
  try {
    const staff=await createTestUser();
    actors.push(staff);tenantIds.push(staff.currentTenantId);
    const outsider=await createTestUser();
    actors.push(outsider);tenantIds.push(outsider.currentTenantId);
    const viewer=await createTestUser();
    actors.push(viewer);tenantIds.push(viewer.currentTenantId);
    await db.insert(tenantUsers).values({tenantId:staff.currentTenantId,userId:viewer.id,role:'member'});
    for (const slug of slugs) {
      const [existing]=await db.select().from(modules).where(eq(modules.slug,slug)).limit(1);
      const module=existing??await createTestModule(slug);
      if(!existing) addedModules.push(module.id);
      await db.insert(tenantModules).values([staff,outsider].map(user=>({
        tenantId:user.currentTenantId,moduleId:module.id,status:'enabled',source:'admin',allowAllMembers:true,
      })));
      await db.insert(tenantUserModuleAccess).values({
        tenantId:staff.currentTenantId,userId:viewer.id,moduleId:module.id,accessLevel:'viewer',
      });
    }
    const Fastify=(await import('fastify')).default;
    const cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../src/lib/auth.js');
    const {registerModuleShellRoutes}=await import('../src/routes/module-shell-routes.js');
    app=Fastify();
    await app.register(cookie);
    await registerModuleShellRoutes(app);
    await app.ready();
    const instance=app;
    const call=(
      method:'GET'|'POST'|'PATCH',url:string,payload?:Payload,user=staff,tenantId=user.currentTenantId,
    ) => instance.inject({method,url,payload,headers:{
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    }});
    const checked=async(method:'GET'|'POST'|'PATCH',url:string,payload?:Payload) => {
      const res=await call(method,url,payload);
      assert.equal(res.statusCode,method==='POST'?201:200,res.body);
      return res.json();
    };
    const stage=async(url:string,record:IndustryRow,status:string,data?:Payload):Promise<IndustryRow> =>
      checked('PATCH',url+'/'+record.id,{expectedVersion:record.version,status,...(data?{data}:{})});

    const inventory=root+'consignment/industry-operations';
    const consignmentLegacy=root+'consignment/work-items';
    const legacy=await checked('POST',consignmentLegacy,{title:'Prior intake item',data:{consignorReference:'LEGACY-S1',askingPriceCents:1100}});
    const consignor=await checked('POST',inventory,{kind:'consignor',title:'Ada Shop',data:{reference:'AD-002'}});
    const stockData={consignorId:consignor.id,sku:'ST-14',askingPriceCents:9500,consignorShareBps:6_025,saleCents:null,saleDate:null,settledDate:null,settlementReference:null};
    const foreignStock=await call('POST',inventory,{kind:'stock_item',title:'Foreign stock',data:stockData},outsider);
    assert.equal(foreignStock.statusCode,404,foreignStock.body);
    const saved=await checked('POST',inventory,{kind:'stock_item',title:'Reading lamp',data:stockData});
    const onFloor=await stage(inventory,saved,'on_floor');
    const rejected=await call('PATCH',inventory+'/'+saved.id,{expectedVersion:onFloor.version,status:'sold'});
    assert.equal(rejected.statusCode,409,rejected.body);
    const sold=await stage(inventory,onFloor,'sold',{saleDate:'2026-12-04',saleCents:9041});
    const paid=await stage(inventory,sold,'settled',{settledDate:'2026-12-05',settlementReference:'EXTERNAL-33'});
    assert.equal(paid.data.saleCents,9041);
    const list=await checked('GET',inventory);
    assert.deepEqual(list.records.find((record:IndustryRow)=>record.id===paid.id),paid);
    assert(!list.records.some((record:IndustryRow)=>record.id===legacy.id));
    const legacyOnly=await checked('GET',consignmentLegacy);
    assert.deepEqual(legacyOnly.items.map((record:IndustryRow)=>record.id),[legacy.id]);
    const foreignRead=await call('GET',inventory,undefined,outsider);
    assert.equal(foreignRead.statusCode,200,foreignRead.body);
    assert.equal(foreignRead.json().records.length,0);
    const viewerWrite=await call('POST',inventory,{kind:'consignor',title:'Do not save',data:{reference:'VIEWER'}},viewer,staff.currentTenantId);
    assert.equal(viewerWrite.statusCode,403,viewerWrite.body);

    const property=root+'hoa-property-management/industry-operations';
    const unit=await checked('POST',property,{kind:'unit',title:'Redwood HOA / B2',data:{propertyName:'Redwood HOA',unitCode:'B2'}});
    const reported=await checked('POST',property,{kind:'maintenance',title:'Check exterior supply',data:{
      unitId:unit.id,category:'plumbing',priority:'urgent',description:'Drip under hose fitting',dueDate:'2026-12-05',assignee:null,scheduledDate:null,resolution:null,reviewNote:null,
    }});
    const assigned=await stage(property,reported,'assigned',{assignee:'Holt Plumbing'});
    const scheduled=await stage(property,assigned,'scheduled',{scheduledDate:'2026-12-05'});
    const reviewed=await stage(property,scheduled,'awaiting_acceptance',{resolution:'Valve fitted.'});
    const rework=await stage(property,reviewed,'scheduled',{resolution:null,reviewNote:'Add pressure test.'});
    const secondReview=await stage(property,rework,'awaiting_acceptance',{resolution:'Valve fitted and pressure checked.'});
    const accepted=await stage(property,secondReview,'accepted',{reviewNote:'No leak after pressure check.'});
    const history=await checked('GET',property);
    assert.deepEqual(history.records.find((record:IndustryRow)=>record.id===accepted.id),accepted);
    const stale=await call('PATCH',property+'/'+accepted.id,{expectedVersion:secondReview.version,status:'accepted',data:{reviewNote:'stale'}});
    assert.equal(stale.statusCode,409,stale.body);
  } finally {
    await app?.close();
    if(tenantIds.length) {
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,tenantIds));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenantIds));
      await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId,tenantIds));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,tenantIds));
    }
    if(actors[0]&&actors[2]) await db.delete(tenantUsers).where(and(
      eq(tenantUsers.tenantId,actors[0].currentTenantId),eq(tenantUsers.userId,actors[2].id),
    ));
    for (const user of actors) await cleanupUser(user.id);
    for (const id of addedModules) await cleanupModule(id);
  }
});
