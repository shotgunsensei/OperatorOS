import {expect,test,type Page} from '@playwright/test';
import {signInToExactAppRoot} from './exact-host-sso';
import {randomUUID,createHash} from 'node:crypto';
import {Client} from 'pg';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';

const slug='pet-service-manager',app='https://app.operatoros.net',auth='https://auth.operatoros.net';
const workspace='/app/apps/'+slug,operations='/api/modules/'+slug+'/industry-operations';
const reports=operations+'/owner-new-visit';
type Row={id:string;status:string;version:number;data:Record<string,unknown>};
async function sameOrigin(page:Page,tenant:string,path:string,method='GET',payload?:object){
 return page.evaluate(async({tenant,path,method,payload})=>{
  const res=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
   headers:{'X-Tenant-Id':tenant,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
  return {status:res.status,body:await res.json(),cache:res.headers.get('cache-control')};
 },{tenant,path,method,payload});
}
test('Pet household new request is manually booked with an exact recoverable disposition without billing',async({page,request,browser,context})=>{
 test.setTimeout(150_000);
 const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
 const tenant=process.env.OPERATOROS_PET_NEW_VISIT_PILOT_TENANT_ID;
 expect(tenant).toMatch(/^[a-f0-9-]{36}$/);if(!tenant)throw Error('Dedicated pilot tenant required');
 expect(process.env.OPERATOROS_PET_NEW_VISIT_ENABLED).toBe('1');
 const emails=['manager','owner-a','owner-b'].map(name=>'pet-portal-'+name+'-'+randomUUID()+'@example.test');
 const password='Synthetic-Pet-Portal-108!'+randomUUID(),staff='Synthetic care manager';
 const expected='Practiced settling calmly today.';
 const privateMarkers=['PRIVATE HOUSEHOLD HANDOFF','PRIVATE HANDLING','PRIVATE STAFF LOCATION','PRIVATE INSTRUCTIONS','PRIVATE FOLLOWUP','ANOTHER HOUSEHOLD REPORT'];
 const pg=new Client({connectionString:database.url});
 const ownerContext=await browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 const otherContext=await browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 let promoted:string|undefined,connected=false;
 try{
  const permitted=new Set([rootUrl,auth,app]);
  for(const [i,c] of [context,ownerContext,otherContext].entries())await c.route('**/*',route=>{
   const req=route.request();
   if(!permitted.has(new URL(req.url()).origin))return route.abort();
   return route.continue({headers:{...req.headers(),'x-forwarded-for':'10.77.36.'+String(31+i)}});
  });
  for(const [i,email] of emails.entries()){
   const res=await request.post(apiUrl+'/v1/auth/register',{headers:{host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net',
    'x-forwarded-proto':'https','x-forwarded-for':'10.77.37.'+String(31+i)},data:{email,password,name:i===0?staff:'Synthetic household viewer '+i}});
   expect(res.status(),await res.text()).toBe(202);
  }
  await pg.connect();connected=true;
  const identities=await pg.query<{id:string;email:string;home:string}>('SELECT id,email,current_tenant_id AS home FROM users WHERE email=ANY($1)',[emails]);
  expect(identities.rows).toHaveLength(3);
  const [manager,owner,other]=emails.map(email=>identities.rows.find(r=>r.email===email)!);
  const modules=await pg.query<{id:string;status:string}>('SELECT id,status FROM modules WHERE slug=$1 AND base_url=$2 AND archived_at IS NULL',[slug,workspace]);
  expect(modules.rows).toHaveLength(1);const module=modules.rows[0];
  if(module.status==='coming_soon'){
   const change=await pg.query<{id:string}>("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon' RETURNING id",[module.id]);
   promoted=change.rows[0]?.id;expect(promoted).toBe(module.id);
  }else expect(['live','active','beta']).toContain(module.status);
  await pg.query("INSERT INTO tenants(id,name,slug,type,owner_user_id,status) VALUES($1,'Synthetic Pet office',$2,'company',$3,'active')",[tenant,'pet-portal-fixture-'+tenant,manager.id]);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'owner'),($1,$3,'viewer'),($1,$4,'viewer')",[tenant,manager.id,owner.id,other.id]);
  await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=ANY($2)',[tenant,[manager.id,owner.id,other.id]]);
  await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES($1,$2,'enabled','admin',true)",[tenant,module.id]);
  await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES($1,$2,$3,'manager'),($1,$4,$3,'none'),($1,$5,$3,'none')",[tenant,manager.id,module.id,owner.id,other.id]);

  await page.setViewportSize({width:1440,height:900});
  await signInToExactAppRoot(page,rootUrl,emails[0],password);
  // The same actual manager's own non-pilot organization gets no feature
  // access, but the availability read resolves normally instead of producing 404.
  await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES($1,$2,'enabled','admin',true) ON CONFLICT(tenant_id,module_id) DO UPDATE SET status='enabled',allow_all_members=true",[manager.home,module.id]);
  expect(await sameOrigin(page,manager.home,reports+'/admin/availability')).toMatchObject({status:200,body:{tenantId:manager.home,enabled:false}});
  const post=async(kind:string,title:string,data:object)=>{
   const res=await sameOrigin(page,tenant,operations,'POST',{kind,title,data});expect(res.status,JSON.stringify(res.body)).toBe(201);return res.body as Row;
  };
  const house=await post('household','Synthetic Moss household',{handoff:privateMarkers[0]});
  const pet=await post('pet_profile','Moss',{householdId:house.id,species:'Dog',handling:privateMarkers[1]});
  const unrelated=await post('household','Synthetic separate household',{handoff:'OTHER HOUSEHOLD PRIVATE'});
  const pair={householdId:house.id,householdVersion:house.version,petId:pet.id,petVersion:pet.version,recipientId:owner.id};
  const query=(v:Record<string,unknown>)=>'?'+new URLSearchParams(Object.entries(v).map(([k,v])=>[k,String(v)]));
  const reviewPath=reports+'/admin'+query(pair);
  const customer=await ownerContext.newPage(),neighbor=await otherContext.newPage();
  await signInToExactAppRoot(customer,rootUrl,emails[1],password);await signInToExactAppRoot(neighbor,rootUrl,emails[2],password);
  const read=(p:Page=customer)=>sameOrigin(p,tenant,reports);
  expect((await read()).body).toEqual({tenantId:tenant,recipientId:owner.id,grants:[]});
  expect((await read(neighbor)).body.grants).toEqual([]);
  expect((await sameOrigin(customer,tenant,operations)).status).toBe(403);
  expect((await sameOrigin(page,tenant,reports+'/admin'+query({...pair,householdId:unrelated.id,householdVersion:unrelated.version}))).status).toBe(404);
  const check=await sameOrigin(page,tenant,reviewPath);expect(check.status,JSON.stringify(check.body)).toBe(200);
  expect(check.body).toMatchObject({state:'available',recipient:{userId:owner.id},preview:{petName:'Moss'}});
  const command={action:'grant',...pair,membershipId:check.body.recipient.membershipId,accessId:check.body.recipient.accessId,
   sourceDigest:check.body.sourceDigest,confirmed:true};
  expect((await sameOrigin(page,tenant,reports+'/admin','POST',{...command,sourceDigest:'0'.repeat(64)})).status).toBe(409);
  const result=await sameOrigin(page,tenant,reports+'/admin','POST',command);expect(result.status,JSON.stringify(result.body)).toBe(200);
  const grantId=result.body.grantId;
  expect((await sameOrigin(page,tenant,reports+'/admin','POST',command)).body.grantId).toBe(grantId);
  expect((await read()).body.grants[0]).toMatchObject({grantId,preview:{petName:'Moss'},request:null});
  expect((await read(neighbor)).body.grants).toEqual([]);
  expect((await sameOrigin(customer,owner.home,reports)).status).toBe(404);
  expect(JSON.stringify((await read()).body)).not.toContain(privateMarkers[0]);
  expect(JSON.stringify((await read()).body)).not.toContain(privateMarkers[1]);
  const date=new Date(Date.now()+7*86_400_000).toISOString().slice(0,10);
  const preference={grantId,serviceType:'training',preferredDate:date,preferredTime:'09:30',confirmed:true};
  expect((await sameOrigin(neighbor,tenant,reports,'POST',preference)).status).toBe(404);
  await customer.goto(app+'/app/pet-new-visit-requests');
  await customer.getByRole('button',{name:'Load my new visit authorizations'}).click();
  const form=customer.getByRole('form',{name:'Request new visit'});
  await expect(form).toBeVisible();
  await form.getByLabel('Preferred service').selectOption('training');
  await form.getByLabel('Preferred local date').fill(date);
  await form.getByLabel('Preferred local time').fill('09:30');
  await form.getByRole('checkbox').check();
  let deliveries=0;
  await customer.route(app+reports,async route=>{
   if(route.request().method()!=='POST')return route.continue();
   deliveries++;const r=await route.fetch({url:webUrl+reports,maxRedirects:0,headers:{...await route.request().allHeaders(),
    host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});
   expect(r.status()).toBe(200);await route.abort('failed');
  });
  await form.getByRole('button',{name:'Submit pending new visit request'}).click();
  await expect(customer.getByRole('status')).toContainText('Exact new visit request receipt recorded');
  await customer.unroute(app+reports);
  expect(deliveries).toBe(1);
  const recorded=(await read()).body.grants[0].request;
  expect(recorded).toMatchObject({serviceType:'training',preferredDate:date,preferredTime:'09:30',state:'pending',review:null});
  expect((await sameOrigin(customer,tenant,reports,'POST',preference)).body.request.id).toBe(recorded.id);
  expect((await sameOrigin(customer,tenant,reports,'POST',{...preference,preferredTime:'10:30'})).status).toBe(409);
  expect((await sameOrigin(customer,tenant,reports+'/admin/queue')).status).toBe(403);

  await page.goto(app+workspace);
  const desk=page.getByRole('region',{name:'Household new visit request desk'});
  await expect(desk).toBeVisible();
  await desk.getByRole('button',{name:'Load current new visit request queue'}).click();
  await desk.getByRole('button',{name:'Select this exact request'}).click();
  await desk.getByRole('button',{name:'Check recipient and pet'}).click();
  await expect(desk.getByText('Pending staff review. No appointment reserved.')).toBeVisible();
  await desk.getByRole('checkbox',{name:'I reviewed the exact preference for a staff booking draft, not a confirmed appointment.'}).check();
  let reviews=0;
  await page.route(app+reports+'/admin',async route=>{
   if(route.request().method()!=='POST')return route.continue();
   reviews++;const r=await route.fetch({url:webUrl+reports+'/admin',maxRedirects:0,headers:{...await route.request().allHeaders(),
    host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});
   expect(r.status()).toBe(200);await route.abort('failed');
  });
  await desk.getByRole('button',{name:'Record draft review'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact reviewed draft receipt recorded');
  await page.unroute(app+reports+'/admin');
  expect(reviews).toBe(1);
  const reviewed=(await read()).body.grants[0].request;
  expect(reviewed).toMatchObject({id:recorded.id,digest:recorded.digest,state:'reviewed_for_draft',review:{id:expect.any(String)}});
  const draftQuery={grantId,requestId:reviewed.id,requestDigest:reviewed.digest,reviewId:reviewed.review.id};
  expect((await sameOrigin(page,tenant,reports+'/admin/draft'+query({...draftQuery,reviewId:randomUUID()}))).status).toBe(409);
  await desk.getByRole('button',{name:'Open exact reviewed booking draft'}).click();
  await expect(page.getByRole('region',{name:'Reviewed household request draft'})).toContainText(reviewed.review.id);
  const formManager=page.getByRole('form',{name:'Book service',exact:true});
  await expect(formManager.getByLabel('Pet and household',{exact:true})).toHaveValue(pet.id);
  await expect(formManager.getByRole('combobox',{name:'Visit service category',exact:true})).toHaveValue('training');
  await expect(formManager.getByLabel('Visit date',{exact:true})).toHaveValue(date);
  await expect(formManager.getByLabel('Local start time',{exact:true})).toHaveValue('09:30');
  // Ordinary occupancy rules apply even with an exact reviewed request.
  const blocker=await post('service_booking','Synthetic existing appointment',{petId:pet.id,serviceType:'training',packageId:null,date,startTime:'09:30',duration:45,
    staff:'Synthetic conflict staff',location:'Office',instruction:'',followUp:''});
  await formManager.getByLabel('Assigned staff member').fill('PRIVATE STAFF ASSIGNMENT');
  await formManager.getByLabel('Service location').fill('PRIVATE STAFF LOCATION');
  const bookData={petId:pet.id,serviceType:'training',packageId:null,date,startTime:'09:30',duration:45,staff:'PRIVATE STAFF ASSIGNMENT',
    location:'PRIVATE STAFF LOCATION',instruction:'',followUp:''};
  const bookCommand={...draftQuery,commandNonce:randomUUID(),confirmed:true,title:'Private training',data:bookData};
  expect((await sameOrigin(customer,tenant,reports+'/admin/book','POST',bookCommand)).status).toBe(403);
  expect((await sameOrigin(page,tenant,reports+'/admin/book','POST',bookCommand)).status).toBe(409);
  expect((await read()).body.grants[0].request.booking).toBeNull();
  expect((await sameOrigin(page,tenant,operations+'/'+blocker.id,'PATCH',{expectedVersion:blocker.version,status:'cancelled'})).status).toBe(200);
  // The real native form submits once. The server commits, its transport
  // response is deliberately lost, and the exact receipt GET recovers it.
  let bookingPosts=0,submitted:object|undefined;
  await page.route(app+reports+'/admin/book',async route=>{
   if(route.request().method()!=='POST')return route.continue();
   bookingPosts++;submitted=route.request().postDataJSON();
   const r=await route.fetch({url:webUrl+reports+'/admin/book',maxRedirects:0,headers:{...await route.request().allHeaders(),
    host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});
   expect(r.status(),await r.text()).toBe(200);await route.abort('failed');
  });
  await formManager.getByRole('button',{name:'Save linked appointment'}).click();
  await expect(formManager).not.toBeVisible();
  await page.unroute(app+reports+'/admin/book');
  expect(bookingPosts).toBe(1);expect(submitted).toBeTruthy();
  const disposition=(await read()).body.grants[0].request.booking;
  expect(disposition).toMatchObject({state:'booked_as_requested',duration:45,id:expect.any(String)});
  expect(Object.keys(disposition).sort()).toEqual(['duration','id','recordedAt','state']);
  expect(JSON.stringify((await read()).body)).not.toContain('PRIVATE STAFF');
  expect((await read(neighbor)).body.grants).toEqual([]);
  expect((await sameOrigin(page,tenant,reports+'/admin/book','POST',submitted)).body.booking.id).toBe(disposition.id);
  expect((await sameOrigin(page,tenant,reports+'/admin/book','POST',{...submitted,data:{...bookData,duration:60}})).status).toBe(409);
  const count=await pg.query<{id:string;version:number;status:string}>("SELECT id,version,status FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:service_booking' ORDER BY status",[tenant]);
  expect(count.rows).toHaveLength(2);const linked=count.rows.find(x=>x.status==='booked');expect(linked).toBeTruthy();
  expect((await sameOrigin(page,tenant,reports+'/admin/draft'+query(draftQuery))).status).toBe(409);
  await customer.reload();await customer.getByRole('button',{name:'Load my new visit authorizations'}).click();
  await expect(customer.getByText('Appointment booked for the requested preference')).toBeVisible();
  await expect(customer.getByText('Booking receipt: '+disposition.id)).toBeVisible();
  expect((await sameOrigin(page,tenant,operations+'/'+linked!.id,'PATCH',{expectedVersion:linked!.version,status:'cancelled'})).status).toBe(200);
  expect((await read()).body.grants[0].request.booking).toMatchObject({id:disposition.id,state:'cancelled'});
  expect((await sameOrigin(page,tenant,reports+'/admin/book','POST',submitted)).body.booking.state).toBe('cancelled');
  const types=await pg.query<{item_type:string;n:number}>("SELECT item_type,count(*)::int n FROM module_workflow_items WHERE tenant_id=$1 GROUP BY item_type",[tenant]);
  expect(types.rows.filter(x=>x.item_type.startsWith('industry_v1:private_owner_new_visit')).map(x=>x.n).sort()).toEqual([1,1,1,1]);
  expect(types.rows.some(x=> /credit_ledger|visit_invoice/.test(x.item_type))).toBe(false);
  const generic=await sameOrigin(page,tenant,operations);expect(generic.status).toBe(200);
  expect(JSON.stringify(generic.body)).not.toContain('private_owner_new_visit');
  expect(JSON.stringify(generic.body)).not.toContain(grantId);
  const original=await pg.query('SELECT version,status FROM module_workflow_items WHERE id=ANY($1)',[[house.id,pet.id]]);
  expect(original.rows).toEqual(expect.arrayContaining([{version:house.version,status:house.status},{version:pet.version,status:pet.status}]));

  // A second exact request allows a distinct manager-side command to win
  // while this stale native draft is still open.
  const willow=await post('pet_profile','Willow',{householdId:house.id,species:'Dog',handling:'PRIVATE OTHER PET'});
  const secondPair={...pair,petId:willow.id,petVersion:willow.version};
  const secondCheck=await sameOrigin(page,tenant,reports+'/admin'+query(secondPair));expect(secondCheck.body.state).toBe('available');
  const secondGrant=(await sameOrigin(page,tenant,reports+'/admin','POST',{action:'grant',...secondPair,membershipId:secondCheck.body.recipient.membershipId,
   accessId:secondCheck.body.recipient.accessId,sourceDigest:secondCheck.body.sourceDigest,confirmed:true})).body.grantId;
  const secondReq=(await sameOrigin(customer,tenant,reports,'POST',{...preference,grantId:secondGrant,preferredTime:'11:30'})).body.request;
  const secondReview=(await sameOrigin(page,tenant,reports+'/admin','POST',{action:'review',grantId:secondGrant,requestId:secondReq.id,
    requestDigest:secondReq.digest,confirmed:true})).body.review;
  const secondDraft={grantId:secondGrant,requestId:secondReq.id,requestDigest:secondReq.digest,reviewId:secondReview.id};
  await page.goto(app+workspace);
  const secondDesk=page.getByRole('region',{name:'Household new visit request desk'});
  await secondDesk.getByRole('button',{name:'Load current new visit request queue'}).click();
  await secondDesk.getByRole('article').filter({hasText:'Willow'}).getByRole('button',{name:'Select this exact request'}).click();
  await secondDesk.getByRole('button',{name:'Check recipient and pet'}).click();
  await secondDesk.getByRole('button',{name:'Open exact reviewed booking draft'}).click();
  const conflictingForm=page.getByRole('form',{name:'Book service'});
  await expect(conflictingForm).toBeVisible();
  await conflictingForm.getByLabel('Assigned staff member').fill('PRIVATE DRAFT STAFF');
  await conflictingForm.getByLabel('Service location').fill('PRIVATE DRAFT LOCATION');
  const competitor={...secondDraft,commandNonce:randomUUID(),confirmed:true,title:'Private training',
    data:{...bookData,petId:willow.id,startTime:'11:30',duration:60,staff:'PRIVATE WINNING STAFF',location:'PRIVATE WINNING LOCATION'}};
  const winning=await sameOrigin(page,tenant,reports+'/admin/book','POST',competitor);expect(winning.status).toBe(200);
  const winningDigest=createHash('sha256').update(JSON.stringify([competitor.commandNonce,competitor.title.trim(),
    Object.entries(competitor.data).sort(([a],[b])=>a<b?-1:a>b?1:0)])).digest('hex');
  expect((await sameOrigin(page,tenant,reports+'/admin/book-receipt'+query({...secondDraft,commandDigest:winningDigest}))).body.booking.id).toBe(winning.body.booking.id);
  expect((await sameOrigin(page,tenant,reports+'/admin/book-receipt'+query({...secondDraft,commandDigest:'0'.repeat(64)}))).status).toBe(409);
  let receiptReads=0;
  await page.route(app+reports+'/admin/book-receipt?**',async route=>{receiptReads++;return route.continue();});
  await conflictingForm.getByRole('button',{name:'Save linked appointment'}).click();
  await expect(conflictingForm.getByRole('alert')).toContainText('The selected pet, authorization or request changed');
  await expect(conflictingForm).toBeVisible();expect(receiptReads).toBe(0);
  // An uncertain POST must attempt GET but not recover another command.
  await page.route(app+reports+'/admin/book',async route=>{if(route.request().method()==='POST')return route.abort('failed');return route.continue();});
  await conflictingForm.getByRole('button',{name:'Save linked appointment'}).click();
  await expect(conflictingForm.getByRole('alert')).toContainText('The exact submitted booking could not be confirmed');
  await expect(conflictingForm).toBeVisible();expect(receiptReads).toBe(1);
  await page.unroute(app+reports+'/admin/book');await page.unroute(app+reports+'/admin/book-receipt?**');
  const ownerSecond=(await read()).body.grants.find((g:{grantId:string})=>g.grantId===secondGrant);
  expect(ownerSecond.request.booking).toMatchObject({id:winning.body.booking.id,state:'booked_as_requested',duration:60});
  expect(JSON.stringify(ownerSecond)).not.toContain('PRIVATE WINNING');
  expect((await pg.query<{n:number}>("SELECT count(*)::int n FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:service_booking' AND data->>'petId'=$2",[tenant,willow.id])).rows[0].n).toBe(1);
  await pg.query('DELETE FROM tenant_users WHERE tenant_id=$1 AND user_id=$2',[tenant,owner.id]);
  expect((await read()).status).toBe(404);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'viewer')",[tenant,owner.id]);
  expect((await read()).body.grants).toEqual([]);
  const stale=await sameOrigin(page,tenant,reports+'/admin/draft'+query(draftQuery));expect(stale.status).toBeGreaterThanOrEqual(400);
  const revoke=await sameOrigin(page,tenant,reports+'/admin','POST',{action:'revoke',grantId,petId:pet.id,recipientId:owner.id,expectedVersion:1,confirmed:true});
  expect(revoke.body.state).toBe('revoked');
  if(process.env.OPERATOROS_PET_OWNER_TIMING_RESULT_ENABLED==='1'){
   const timing=operations+'/owner-timing',outcome=timing+'/admin/outcome';
   const today=new Date().toISOString().slice(0,10),nextDate=new Date(Date.parse(date+'T00:00:00Z')+86_400_000).toISOString().slice(0,10);
   const through=new Date(Date.parse(nextDate+'T00:00:00Z')+3*86_400_000).toISOString().slice(0,10);
   const qualification=await post('worker_qualification',staff,{workerId:manager.id,effectiveFrom:today,validThrough:through});
   const room=await post('pet_room','PRIVATE MANAGED ROOM',{roomLabel:'PRIVATE MANAGED ROOM',capacity:1,turnaroundMinutes:10});
   const pack=await post('visit_package','Synthetic exact one-credit package',{petId:pet.id,credits:1,noShowPolicy:'release',serviceType:'training',validFrom:today,validThrough:through});
   const booked=await post('service_booking','Synthetic existing appointment',{petId:pet.id,date,startTime:'14:00',duration:30,staff,location:'PRIVATE MANAGED ROOM',
     instruction:'PRIVATE TIMING INSTRUCTIONS',followUp:'',workerQualificationId:qualification.id,roomId:room.id,packageId:pack.id,serviceType:'training'});
   const timingPair={...pair,visitId:booked.id,visitVersion:booked.version};
   async function grantTiming(p:typeof timingPair){
    const checked=await sameOrigin(page,tenant,timing+'/admin'+query(p));expect(checked.status,JSON.stringify(checked.body)).toBe(200);
    const result=await sameOrigin(page,tenant,timing+'/admin','POST',{action:'grant',...p,membershipId:checked.body.recipient.membershipId,accessId:checked.body.recipient.accessId,sourceDigest:checked.body.sourceDigest,confirmed:true});
    expect(result.status,JSON.stringify(result.body)).toBe(200);return result.body.grantId as string;
   }
   async function requestedTiming(grantId:string){
    const req=await sameOrigin(customer,tenant,timing,'POST',{grantId,preferredDate:nextDate,preferredWindow:'morning',confirmed:true});
    expect(req.status,JSON.stringify(req.body)).toBe(200);const verification=await sameOrigin(page,tenant,timing+'/admin','POST',{action:'verify',grantId,requestId:req.body.request.id,requestDigest:req.body.request.digest,confirmed:true});
    expect(verification.status,JSON.stringify(verification.body)).toBe(200);return {req:req.body.request,staffId:verification.body.staffIntakeId as string};
   }
   const timingGrant=await grantTiming(timingPair),submittedTiming=await requestedTiming(timingGrant);
   const resultPath=outcome+query({staffIntakeId:submittedTiming.staffId});
   expect((await sameOrigin(page,tenant,resultPath)).body).toMatchObject({linked:true,result:null,release:null});
   expect((await sameOrigin(customer,tenant,timing+'/outcomes')).body.results).toEqual([]);
   expect((await sameOrigin(neighbor,tenant,timing+'/outcomes')).body.results).toEqual([]);
   const bookingSnapshot=()=>pg.query('SELECT id,status,version,data FROM module_workflow_items WHERE tenant_id=$1 AND id=ANY($2) ORDER BY id',[tenant,[booked.id,pack.id]]).then(r=>r.rows);
   const before=await bookingSnapshot();
   const bookingCount=()=>pg.query<{n:number}>("SELECT count(*)::int n FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:service_booking'",[tenant]).then(r=>r.rows[0].n);
   const initialCount=await bookingCount();
   await page.goto(app+workspace);await page.getByText('Staff-recorded visit requests',{exact:true}).click();
   const staffDesk=page.getByRole('article',{name:'Alternate timing request'}).filter({hasText:'Moss'});
   await staffDesk.getByLabel('First candidate time').fill('09:00');await staffDesk.getByRole('button',{name:'Record slot check'}).click();
   const candidate=staffDesk.getByRole('article',{name:'09:00 candidate'});await expect(candidate.getByText(/Recorded checks passed/)).toBeVisible();
   await expect(candidate.getByText(/reuse the existing reserved credit/)).toBeVisible();
   await candidate.getByRole('button',{name:'Select this timing option'}).click();
   let moveWrites=0;let applyCommand:object|undefined;
   await page.route(app+operations+'/'+booked.id,async route=>{if(route.request().method()!=='PATCH')return route.fallback();moveWrites++;applyCommand=route.request().postDataJSON();
    const applied=await route.fetch({url:webUrl+operations+'/'+booked.id,maxRedirects:0,headers:{...await route.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});
    expect(applied.status(),await applied.text()).toBe(200);await route.abort('failed');
   },{times:1});
   await candidate.getByRole('button',{name:'Apply internal appointment move'}).click();
   await expect(staffDesk.getByRole('alert')).toContainText('Could not verify this exact appointment move');
   expect(moveWrites).toBe(1);expect(applyCommand).toBeTruthy();
   const moved=await bookingSnapshot();expect(await bookingCount()).toBe(initialCount);
   expect(moved.find(r=>r.id===pack.id)).toEqual(before.find(r=>r.id===pack.id));
   const oldBooking=before.find(r=>r.id===booked.id),newBooking=moved.find(r=>r.id===booked.id);
   expect(newBooking).toMatchObject({id:booked.id,version:booked.version+1,status:'booked',data:{...oldBooking!.data,date:nextDate,startTime:'09:00'}});
   expect((await sameOrigin(customer,tenant,timing+'/outcomes')).body.results).toEqual([]); // deliberate independent release required
   expect((await sameOrigin(page,tenant,operations+'/'+booked.id,'PATCH',applyCommand)).status).toBe(409);
   expect((await pg.query<{n:number}>("SELECT count(*)::int n FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:request_slot_apply_receipt' AND data->>'visitId'=$2",[tenant,booked.id])).rows[0].n).toBe(1);
   await page.reload();await page.getByText('Staff-recorded visit requests',{exact:true}).click();
   const releaseDesk=page.getByRole('region',{name:'Private household timing result release'});await expect(releaseDesk).toBeVisible();
   const review=await sameOrigin(page,tenant,resultPath);expect(review.status,JSON.stringify(review.body)).toBe(200);
   expect(review.body.result.document).toMatchObject({petName:'Moss',originalDate:date,originalTime:'14:00',newDate:nextDate,newTime:'09:00',state:'moved'});
   const release={staffIntakeId:submittedTiming.staffId,grantId:timingGrant,requestId:review.body.result.requestId,moveReceiptId:review.body.result.moveReceiptId,proofDigest:review.body.result.proofDigest,commandId:randomUUID(),confirmed:true};
   expect((await sameOrigin(customer,tenant,outcome,'POST',release)).status).toBe(403);
   expect([403,404]).toContain((await sameOrigin(page,manager.home,outcome,'POST',release)).status);
   expect((await sameOrigin(page,tenant,outcome,'POST',{...release,proofDigest:'0'.repeat(64)})).status).toBe(409);
   await releaseDesk.getByRole('checkbox').check();let outcomeWrites=0;let releasedCommand:object|undefined;
   await page.route(app+outcome,async route=>{if(route.request().method()!=='POST')return route.fallback();outcomeWrites++;releasedCommand=route.request().postDataJSON();
    const r=await route.fetch({url:webUrl+outcome,maxRedirects:0,headers:{...await route.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});
    expect(r.status()).toBe(200);await route.abort('failed');
   },{times:1});
   await releaseDesk.getByRole('button',{name:'Release exact recorded move'}).click();await expect(releaseDesk.getByRole('status')).toHaveText('Exact recorded appointment move released. Nothing was sent.');expect(outcomeWrites).toBe(1);
   const mine=await sameOrigin(customer,tenant,timing+'/outcomes');expect(mine.status).toBe(200);expect(mine.cache).toBe('private, no-store');expect(mine.body.results).toHaveLength(1);
   const released=mine.body.results[0];expect(released.document).toEqual(review.body.result.document);
   expect((await sameOrigin(page,tenant,outcome,'POST',releasedCommand)).body.releaseId).toBe(released.id);
   for(const hidden of [booked.id,pack.id,room.id,qualification.id,submittedTiming.staffId,review.body.result.moveReceiptId,'PRIVATE MANAGED ROOM','PRIVATE TIMING','sourceDigest','proofDigest','workerQualificationId','packageId'])expect(JSON.stringify(mine.body)).not.toContain(hidden);
   expect((await sameOrigin(neighbor,tenant,timing+'/outcomes')).body.results).toEqual([]);
   expect((await sameOrigin(customer,tenant,timing+'?entry=1')).body).toMatchObject({active:1,attention:0,pending:0});
   await customer.goto(app+'/app');await expect(customer.getByRole('link',{name:'Open my pet timing requests'})).toBeVisible();await customer.getByRole('link',{name:'Open my pet timing requests'}).click();
   const ownerResult=customer.getByRole('region',{name:'My recorded appointment moves'});await expect(ownerResult.getByText('Recorded current booked slot: '+nextDate+' at 09:00')).toBeVisible();
   expect(await customer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
   // A competing exact source revision is withheld, not reported as a current move.
   await pg.query('UPDATE module_workflow_items SET version=version+1 WHERE id=$1 AND tenant_id=$2',[booked.id,tenant]);expect((await sameOrigin(customer,tenant,timing+'/outcomes')).body.results).toEqual([]);
   await pg.query('UPDATE module_workflow_items SET version=version-1 WHERE id=$1 AND tenant_id=$2',[booked.id,tenant]);expect((await sameOrigin(customer,tenant,timing+'/outcomes')).body.results).toHaveLength(1);
   const revokeTiming={action:'revoke',grantId:timingGrant,recipientId:owner.id,visitId:booked.id,expectedVersion:1,confirmed:true};
   expect((await sameOrigin(page,tenant,timing+'/admin','POST',revokeTiming)).body.state).toBe('revoked');
   expect((await sameOrigin(customer,tenant,timing+'/outcomes')).body.results).toEqual([]);
   await ownerResult.getByRole('button',{name:'Refresh recorded timing results'}).click();await expect(ownerResult).toHaveCount(0);
   expect(await bookingSnapshot()).toEqual(moved);
   // A separate revoked owner timing request cannot be used to move a native
   // booking through an old manager slot check.
   const staleBooking=await post('service_booking','Synthetic second visit',{petId:willow.id,date,startTime:'15:00',duration:30,staff,location:'PRIVATE MANAGED ROOM',
     instruction:'',followUp:'',workerQualificationId:qualification.id,roomId:room.id,serviceType:'training'});
   const staleGrant=await grantTiming({...timingPair,petId:willow.id,petVersion:willow.version,visitId:staleBooking.id,visitVersion:staleBooking.version});
   const staleReq=await requestedTiming(staleGrant);
   const reviewRow=await post('request_slot_review','Synthetic stale exact check',{requestId:staleReq.staffId,requestVersion:1,reviewIntentId:randomUUID(),firstTime:'10:00',secondTime:null});
   expect(JSON.parse(String(reviewRow.data.results))[0].verdict).toBe('recorded_checks_passed');
   const staleApply={expectedVersion:staleBooking.version,data:{date:nextDate,startTime:'10:00',applyRequestReviewId:reviewRow.id,applyRequestReviewVersion:reviewRow.version}};
   await pg.query('DELETE FROM tenant_users WHERE tenant_id=$1 AND user_id=$2',[tenant,owner.id]);
   expect((await sameOrigin(customer,tenant,timing)).status).toBe(404);
   await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'viewer')",[tenant,owner.id]);
   expect((await sameOrigin(customer,tenant,timing)).body.grants).toEqual([]);
   expect((await sameOrigin(page,tenant,operations+'/'+staleBooking.id,'PATCH',staleApply)).status).toBe(409);
   expect((await sameOrigin(page,tenant,timing+'/admin','POST',{...revokeTiming,grantId:staleGrant,visitId:staleBooking.id})).body.state).toBe('revoked');
   const blocked=await sameOrigin(page,tenant,operations+'/'+staleBooking.id,'PATCH',staleApply);
   expect(blocked.status).toBe(409);expect(JSON.stringify(blocked.body)).toContain('authorization is stale');
   expect((await pg.query<{n:number}>("SELECT count(*)::int n FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:request_slot_apply_receipt'",[tenant])).rows[0].n).toBe(1);
   expect((await pg.query<{n:number}>("SELECT count(*)::int n FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:private_owner_timing_move_result'",[tenant])).rows[0].n).toBe(1);
   expect((await pg.query<{n:number}>("SELECT count(*)::int n FROM module_workflow_items WHERE tenant_id=$1 AND item_type IN ('industry_v1:package_adjustment','industry_v1:visit_invoice')",[tenant])).rows[0].n).toBe(0);
   expect(JSON.stringify((await sameOrigin(page,tenant,operations)).body)).not.toContain('private_owner_timing_move_result');
  }
 }finally{
  try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
  finally{if(connected)await pg.end();await ownerContext.close();await otherContext.close();}
 }
});
