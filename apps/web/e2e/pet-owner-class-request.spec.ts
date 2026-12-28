import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('desktop manager deliberately releases and reviews a private class request; 390px owner accepts a separately released offer and reopens exact native receipt',async({page,browser})=>{
 const origin='http://127.0.0.1:41877',path='/api/modules/pet-service-manager/industry-operations/owner-class';
 const ids=Array.from({length:11},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const [tenant,manager,viewer,householdId,petId,classId,membershipId,accessId,grantId,requestId,receiptId]=ids;
 const nativeId='00000000-0000-4000-8000-000000000099',digest='a'.repeat(64),requestDigest='b'.repeat(64);
 const pair={householdId,householdVersion:1,petId,petVersion:2,classId,classVersion:1,recipientId:viewer};
 const preview={petName:'Exact pet',className:'Published class',date:'2027-12-05',time:'09:00',timeZone:'America/New_York',duration:45,startsAtUtc:'2027-12-05T14:00:00.000Z'};
 const base={tenantId:tenant,version:1,updatedAt:'2027-12-01T14:00:00Z',status:'active'};
 const session={...base,id:classId,kind:'group_class',status:'open',title:'Published class',data:{seriesId:'series',date:preview.date,startTime:preview.time,duration:45}};
 const records=[session,{...base,id:householdId,kind:'household',title:'Exact household',data:{handoff:'PRIVATE household note'}},
  {...base,id:petId,kind:'pet_profile',version:2,title:'Exact pet',data:{householdId,handling:'PRIVATE pet behavior'}},
  {...base,id:'other-house',kind:'household',title:'Other household',data:{}},{...base,id:'other-pet',kind:'pet_profile',title:'Other pet',data:{householdId:'other-house'}}];
 const expiresAt=new Date(Date.now()+86400000).toISOString(),recordedAt=new Date().toISOString();
 let granted=false,request:any=null,receipt:any=null,revoked=false,offered=false,offer:any=null;const writes:any[]=[];
 const offerId='00000000-0000-4000-8000-000000000097',responseId='00000000-0000-4000-8000-000000000098',offerDigest='c'.repeat(64),offerExpiry=new Date(Date.now()+15*60*1000).toISOString();
 const managerView=()=>({...pair,tenantId:tenant,state:granted&&!revoked?'granted':'available',
  grant:granted&&!revoked?{id:grantId,version:1,expiresAt,classId,recipientId:viewer}:null,
  recipient:{userId:viewer,membershipId,accessId,name:'Exact viewer',email:'synthetic@example.test'},preview,sourceDigest:digest,
  request:granted&&!revoked&&request?{...request,receipt}:null,offer:offered?(offer??{state:'available',offerId:null,offerDigest,expiresAt:offerExpiry}):null});
 const ownerView=()=>({tenantId:tenant,recipientId:viewer,grants:granted&&!revoked?[{grantId,expiresAt,preview,request:request?{...request,
  receipt:receipt?{id:receipt.id,decision:receipt.decision,currentStage:receipt.currentStage,recordedAt:receipt.recordedAt}:null}:null,offer}]:[]});
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import Portal,{PetOwnerClassDesk} from './src/components/industry/PetOwnerClass';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(location.pathname==='/owner'?<Portal/>:<PetOwnerClassDesk tenantId={"+JSON.stringify(tenant)+"} records={"+JSON.stringify(records)+"} session={"+JSON.stringify(session)+"} ready reload={()=>{}}/>);"},
  bundle:true,write:false,outfile:'pet-owner-class-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){
   b.onResolve({filter:/components\/(AuthProvider|TenantProvider)$/},args=>({path:args.path.endsWith('AuthProvider')?'auth':'tenant',namespace:'fixture'}));
   b.onLoad({filter:/.*/,namespace:'fixture'},args=>({loader:'js',contents:args.path==='auth'?
    "const user={id:location.pathname==='/owner'?"+JSON.stringify(viewer)+":"+JSON.stringify(manager)+"};const auth={user,loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};export default function Provider({children}){return children};":
    "const t={id:"+JSON.stringify(tenant)+",name:'Synthetic tenant'};const state={activeTenant:t,activeRole:location.pathname==='/owner'?'viewer':'owner',loading:false,tenants:[t],switchTenant:async()=>{}};export function useTenant(){return state};export default function Provider({children}){return children};"}));
  }}]});
 const phone=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'}),customer=await phone.newPage();
 const setup=async(target:typeof page)=>{
  await target.route('**/*',route=>{
   const req=route.request(),url=new URL(req.url()),method=req.method();
   if(url.origin!==origin)return route.abort();
   if(url.pathname==='/owner'||url.pathname==='/manager')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
   const answer=(json:any,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private, no-store'}});
   if(url.pathname===path+'/admin/availability')return answer({tenantId:tenant,enabled:true});
   if(url.pathname===path+'/admin/revocation'&&method==='GET')return revoked?answer({tenantId:tenant,grantId,classId,recipientId:viewer,version:2,state:'revoked'}):answer({},404);
   if(url.pathname===path+'/admin'&&method==='GET')return answer(managerView());
   if(url.pathname===path+'/admin'&&method==='POST'){
    const command=req.postDataJSON();writes.push(command);
    if(command.action==='grant'){granted=true;return answer({grantId,state:'granted'});}
    if(command.action==='review'){receipt={id:receiptId,decision:command.decision,currentStage:'queued',recordedAt,nativeId};request={...request,state:'reviewed'};return route.abort('failed');}
    if(command.action==='release_offer'){offer={state:'released',offerId,offerDigest,expiresAt:offerExpiry};return route.abort('failed');}
    if(command.action==='revoke'){revoked=true;return route.abort('failed');}
   }
   if(url.pathname===path+'/offer'&&method==='POST'){
    const command=req.postDataJSON();writes.push(command);
    offer={state:'accepted',offerId,offerDigest,expiresAt:offerExpiry,receiptId:responseId,recordedAt,enrollmentStage:'reserved'};
    receipt={...receipt,currentStage:'accepted'};return route.abort('failed');
   }
   if(url.pathname===path&&method==='GET')return answer(ownerView());
   if(url.pathname===path&&method==='POST'){const command=req.postDataJSON();writes.push(command);request={id:requestId,digest:requestDigest,recordedAt,state:'pending',receipt:null};return route.abort('failed');}
   return answer({error:'Not available'},404);
  });
 };
 try{
  await setup(page);await setup(customer);await page.setViewportSize({width:1280,height:900});
  await page.goto(origin+'/manager');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  const desk=page.getByRole('region',{name:'Private owner class request'});
  await expect(desk).toBeVisible();
  await desk.getByLabel('Pet and household').selectOption(petId);await desk.getByLabel('Exact household viewer account ID').fill(viewer);
  await desk.getByRole('button',{name:'Review exact class and household viewer'}).click();
  await expect(desk.getByText('Verified viewer: Exact viewer (synthetic@example.test)')).toBeVisible();
  await expect(desk.getByRole('button',{name:'Release private class request access'})).toBeDisabled();
  await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Release private class request access'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact class request authorization is present');
  expect(writes).toHaveLength(1);
  await customer.goto(origin+'/owner');await customer.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  await customer.getByRole('button',{name:'Load my class authorizations'}).click();
  const card=customer.getByRole('article',{name:'Class request for Exact pet'});
  await expect(card).toContainText('Published class');
  await expect(customer.getByText(/Other pet|Other household|PRIVATE/)).toHaveCount(0);
  await expect(card.getByRole('button',{name:'Submit exact class enrollment request'})).toBeDisabled();
  await card.getByRole('checkbox').check();await card.getByRole('button',{name:'Submit exact class enrollment request'}).click();
  await expect(card).toContainText('Pending staff review. No seat, waitlist place, credit or payment is confirmed.');
  await expect(customer.getByRole('status')).toContainText('Exact request receipt recorded');
  expect(writes).toHaveLength(2);expect(writes[1]).toEqual({grantId,confirmed:true});
  expect(await customer.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button',{name:'Review exact class and household viewer'}).click();
  await expect(desk.getByText(/Pending staff review/)).toBeVisible();
  await expect(desk.getByRole('button',{name:'Review and reserve native class seat'})).toBeDisabled();
  await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Review and add to native waitlist'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact staff review receipt is present');
  expect(writes).toHaveLength(3);expect(writes[2]).toEqual({action:'review',grantId,requestId,requestDigest,decision:'waitlist',confirmed:true});
  await expect(desk.getByText(/Staff recorded a waitlist entry. Current stage: queued. This is not confirmed enrollment/)).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
  await customer.getByRole('button',{name:'Load my class authorizations'}).click();
  await expect(card).toContainText('Staff recorded a waitlist entry. Current stage: queued. This is not confirmed enrollment.');
  await expect(card).toContainText(receiptId);await expect(card).not.toContainText(nativeId);
  expect(writes).toHaveLength(3);
  // Native roster has offered a seat, but the household cannot accept until
  // separately released by staff. Simulate response loss on both writes.
  offered=true;receipt={...receipt,currentStage:'offered'};
  await customer.getByRole('button',{name:'Load my class authorizations'}).click();
  await expect(card).toContainText('Current stage: offered');
  await expect(card.getByRole('button',{name:'Accept exact seat offer'})).toHaveCount(0);
  await desk.getByRole('button',{name:'Review exact class and household viewer'}).click();
  await expect(desk.getByRole('button',{name:'Release exact waitlist offer to this household'})).toBeDisabled();
  await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Release exact waitlist offer to this household'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact seat offer released privately');
  expect(writes[3]).toEqual({action:'release_offer',grantId,offerDigest,confirmed:true});
  await customer.getByRole('button',{name:'Load my class authorizations'}).click();
  await expect(card.getByRole('button',{name:'Accept exact seat offer'})).toBeDisabled();
  await card.getByRole('checkbox').check();await card.getByRole('button',{name:'Accept exact seat offer'}).click();
  await expect(customer.getByRole('status')).toContainText('Exact offer response receipt recorded');
  await expect(card).toContainText('Native reservation stage: reserved');
  await expect(card).toContainText(responseId);await expect(card).not.toContainText(nativeId);
  expect(writes[4]).toEqual({grantId,offerId,offerDigest,decision:'accept',confirmed:true});
  await customer.getByRole('button',{name:'Load my class authorizations'}).click();
  await expect(card).toContainText(responseId);await expect(card.getByRole('button',{name:'Accept exact seat offer'})).toHaveCount(0);
  expect(writes).toHaveLength(5);
  expect(await customer.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Revoke class request access'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact class request authorization revoked');
  await customer.getByRole('button',{name:'Load my class authorizations'}).click();
  await expect(customer.getByText('No current class authorizations are available for this account.')).toBeVisible();
  expect(writes).toHaveLength(6);
 }finally{await phone.close();}
});
