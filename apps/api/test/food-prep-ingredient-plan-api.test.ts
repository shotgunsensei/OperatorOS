import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {sql} from 'drizzle-orm';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db,databasePool} from '../src/db.js';
import {tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerModuleShellRoutes} from '../src/routes/module-shell-routes.js';
import {deleteFoodRegisterTenantData} from '../src/lib/industry/food-register-lifecycle.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed manager prep ingredient snapshot combines exact variants without stock or order mutation',async()=>{
  await ensureSchemaReady();
  const {applyOperatorOSDatabaseRelease}=await import('../src/lib/database-release.js');await applyOperatorOSDatabaseRelease();
  const app=Fastify(),owner=await createTestUser(),cashier=await createTestUser(),neighbor=await createTestUser();
  const tenant=owner.currentTenantId,slug='food-truck-ops',station=randomUUID(),menu=randomUUID(),base='/v1/modules/'+slug+'/register';
  let moduleId:string|undefined;
  try{
    moduleId=(await createTestModule(slug)).id;
    await db.insert(tenantModules).values([tenant,neighbor.currentTenantId].map(tenantId=>({tenantId,moduleId:moduleId!,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
    await db.insert(tenantUsers).values({tenantId:tenant,userId:cashier.id,role:'member'});
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:cashier.id,moduleId,accessLevel:'user'});
    await app.register(cookie);await registerModuleShellRoutes(app);await app.ready();
    async function call(method:'GET'|'PUT'|'POST',path:string,status:number,body?:object,user=owner,scope=tenant){
      const res=await app.inject({method,url:base+path,payload:body,headers:{authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),'x-tenant-id':scope}});
      assert.equal(res.statusCode,status,res.body);assert.equal(res.headers['cache-control'],'no-store');return res.json();
    }
    const st='/stations/'+station,stock=st+'/stock',recipe=stock+'/menus/'+menu+'/recipes/',plan=stock+'/menus/'+menu+'/prep-plan';
    const items=[{id:'tea',name:'Tea'},{id:'soup',name:'Soup'},{id:'plain',name:'Plain bread'},{id:'special',name:'Special'}].map(item=>({...item,allergyNotes:'',variants:[{id:'regular',name:'Regular',priceCents:300}],modifierGroups:item.id==='special'?[{id:'side',name:'Choose side',minimum:1,maximum:1,options:[{id:'x',name:'Side',cents:0}]}]:[]}));
    const definition={label:'Prep menu',items,favoriteItemIds:[],taxBasisPoints:0,effectiveAt:null};
    await call('PUT',st,201,{label:'Actual counter',cashierId:cashier.id});await call('PUT',st+'/menus/'+menu,201,definition);
    const flour=randomUUID(),water=randomUUID(),add=async(id:string,name:string,unit:string)=>call('PUT',stock+'/ingredients/'+id,201,{name,unit,lowStockAt:null});
    await add(flour,'Flour','g');await add(water,'Water','mL');
    const movement=(id:string)=>stock+'/ingredients/'+id+'/movements/';
    await call('PUT',movement(flour)+randomUUID(),201,{kind:'count',quantity:250,revision:0,reason:'Measured opening'});
    const teaRecipe=randomUUID(),soupRecipe=randomUUID();
    const recipeOf=(itemId:string,ingredients:{ingredientId:string;quantity:number}[],baseRecipeId:string|null=null,batchYield=1)=>({itemId,variantId:'regular',ingredients,baseRecipeId,batchYield});
    await call('PUT',recipe+teaRecipe,201,recipeOf('tea',[{ingredientId:flour,quantity:100},{ingredientId:water,quantity:40}],null,2));
    await call('PUT',recipe+soupRecipe,201,recipeOf('soup',[{ingredientId:flour,quantity:100}]));
    const selection=(itemId:string,quantity:number)=>({itemId,variantId:'regular',quantity});
    const batch={lines:[selection('tea',4),selection('soup',2)]};
    const before=await call('GET',stock+'/ingredients',200);
    const result=await call('POST',plan,200,batch);
    assert.equal(result.stationId,station);assert.equal(result.menuId,menu);assert.equal(result.status,'balance_unknown');
    assert.deepEqual(result.lines.map((x:any)=>[x.itemId,x.quantity,x.recipeId,x.recipeRevision,x.status]),[['tea',4,teaRecipe,1,'covered'],['soup',2,soupRecipe,1,'covered']]);
    assert.deepEqual(result.ingredients.map((x:any)=>[x.ingredientId,x.required,x.unit,x.onHand,x.shortage,x.revision]),[[flour,400,'g',250,150,1],[water,80,'mL',null,null,0]]);
    assert.deepEqual(await call('GET',stock+'/ingredients',200),before);
    const count=await call('GET',movement(flour).slice(0,-1),200);assert.equal(count.movements.length,1);
    const unknown=await call('POST',plan,200,{lines:[...batch.lines,selection('plain',1)]});assert.equal(unknown.status,'coverage_unknown');assert.deepEqual(unknown.ingredients,[]);assert.equal(unknown.lines.at(-1).status,'missing_recipe');
    const modifier=await call('POST',plan,200,{lines:[selection('special',1)]});assert.equal(modifier.status,'coverage_unknown');assert.equal(modifier.lines[0].status,'unsupported_modifiers');
    await call('POST',plan,400,{lines:[selection('tea',1),selection('tea',2)]});await call('POST',plan,400,{lines:[selection('tea',501)]});
    await call('POST',plan,404,{lines:[selection('not-menu-item',1)]});await call('POST',plan,403,batch,cashier);await call('POST',plan,404,batch,neighbor,neighbor.currentTenantId);
    await call('PUT',movement(water)+randomUUID(),201,{kind:'count',quantity:0,revision:0,reason:'Measured zero'});
    const revised=randomUUID();await call('PUT',recipe+revised,201,recipeOf('tea',[{ingredientId:flour,quantity:20},{ingredientId:water,quantity:10}],teaRecipe));
    const again=await call('POST',plan,200,batch);assert.equal(again.status,'recorded_balances');
    assert.equal(again.lines[0].recipeId,revised);assert.equal(again.lines[0].recipeRevision,2);
    assert.deepEqual(again.ingredients.map((x:any)=>[x.required,x.onHand,x.shortage]),[[280,250,30],[40,0,40]]);
    const runRoot=stock+'/prep-runs/',runId=randomUUID(),runPath=runRoot+runId;
    const planInput={...batch,menuId:menu,basis:again.basis,reference:'UNSTARTED-01',internalOnly:true};
    await call('PUT',runPath,201,planInput);const cancellationPath=runPath+'/cancellation/'+randomUUID(),cancelInput={planBasis:again.basis,reason:'Service cancelled before prep began',notStarted:true};
    await call('PUT',cancellationPath,403,cancelInput,cashier);await call('PUT',cancellationPath,404,cancelInput,neighbor,neighbor.currentTenantId);
    await call('PUT',cancellationPath,409,{...cancelInput,planBasis:'0'.repeat(64)});await call('PUT',cancellationPath,400,{...cancelInput,notStarted:false});
    const cancelled=await call('PUT',cancellationPath,201,cancelInput);assert.deepEqual(await call('PUT',cancellationPath,200,cancelInput),cancelled);
    await call('PUT',cancellationPath,409,{...cancelInput,reason:'Changed reason'});
    const measurement={planBasis:again.basis,outputs:[{lineNo:1,quantity:0},{lineNo:2,quantity:0}],consumed:[{ingredientId:flour,unit:'g',quantity:0},{ingredientId:water,unit:'mL',quantity:0}],note:'Actual physical measurement',measuredOnly:true};
    await call('PUT',runPath+'/measurement/'+randomUUID(),409,measurement);
    const view=await call('GET',runRoot.slice(0,-1),200);assert.deepEqual(view.runs.find((r:any)=>r.id===runId).cancellation,cancelled);assert.equal(view.runs.find((r:any)=>r.id===runId).measurement,null);
    const measuredRun=runRoot+randomUUID();await call('PUT',measuredRun,201,{...planInput,reference:'MEASURED-01'});await call('PUT',measuredRun+'/measurement/'+randomUUID(),201,measurement);
    await call('PUT',measuredRun+'/cancellation/'+randomUUID(),409,cancelInput);
    const nextPath=runRoot+'next-unfinished';assert.equal((await call('GET',nextPath,200)).run,null);
    await call('GET',nextPath,403,undefined,cashier);await call('GET',nextPath,404,undefined,neighbor,neighbor.currentTenantId);
    const oldRun=randomUUID();await call('PUT',runRoot+oldRun,201,{...planInput,reference:'OLD-UNFINISHED'});
    await db.execute(sql`UPDATE module_workflow_items SET created_at=NOW()-INTERVAL '2 days' WHERE tenant_id=${tenant} AND id=${oldRun}`);
    for(let i=0;i<26;i++){const newer=randomUUID();await call('PUT',runRoot+newer,201,{...planInput,reference:'NEW-'+i});}
    assert.ok(!(await call('GET',runRoot.slice(0,-1),200)).runs.some((r:any)=>r.id===oldRun));
    const old=await call('GET',nextPath,200);assert.equal(old.run.id,oldRun);assert.equal(old.run.basis,again.basis);assert.equal(old.run.measurement,null);
    await call('PUT',runRoot+oldRun+'/measurement/'+randomUUID(),201,measurement);assert.notEqual((await call('GET',nextPath,200)).run.id,oldRun);
    // Planning did not create tickets, moves, claims or cash events; only the two explicit counts exist.
    assert.equal((await db.execute<{n:number}>(sql`SELECT count(*)::int AS n FROM food_register_orders WHERE tenant_id=${tenant}`)).rows[0].n,0);
    assert.equal((await db.execute<{n:number}>(sql`SELECT count(*)::int AS n FROM food_register_stock_movements WHERE tenant_id=${tenant}`)).rows[0].n,2);
    const successor=randomUUID();await call('PUT',st+'/menus/'+successor+'?base='+menu,201,{...definition,label:'Updated prep menu'});
    assert.equal((await call('POST',plan,409,batch)).code,'REGISTER_RECIPE_MENU_CHANGED');
  }finally{await app.close();await db.execute(sql`DELETE FROM module_workflow_items WHERE tenant_id=${tenant} AND module_slug='food-truck-ops' AND item_type IN ('private_food_prep_run_v1','private_food_prep_run_measured_v1','private_food_prep_run_cancelled_v1')`);await db.transaction(tx=>deleteFoodRegisterTenantData(tx,tenant));await cleanupUser(cashier.id);await cleanupUser(neighbor.id);await cleanupUser(owner.id);if(moduleId)await cleanupModule(moduleId);await databasePool.end();}
});
