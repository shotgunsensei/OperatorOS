import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');


for(const scenario of ['withdraw','decline'])test('phone exact '+scenario+' timing request and manager sees terminal receipt without staff intake',async({page,browser})=>{
 const origin='http://127.0.0.1:42645',path='/api/modules/pet-service-manager/industry-operations/owner-timing';
 const ids=Array.from({length:10},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const [tenant,manager,viewer,householdId,petId,visitId,membershipId,accessId,grantId,requestId]=ids;
 const receiptId='00000000-0000-4000-8000-000000000011';
 const digest='a'.repeat(64),requestDigest='b'.repeat(64),date='2027-12-05',recordedAt=new Date().toISOString(),expiresAt=new Date(Date.now()+86400000).toISOString();
 const pair={householdId,householdVersion:1,petId,petVersion:1,visitId,visitVersion:1,recipientId:viewer};
 const base={tenantId:tenant,version:1,updatedAt:recordedAt,status:'active'};
 const records=[{...base,id:householdId,kind:'household',title:'Household',data:{}},
  {...base,id:petId,kind:'pet_profile',title:'Moss',data:{householdId}},
  {...base,id:visitId,kind:'service_booking',title:'Moss booking',status:'booked',data:{petId,date,startTime:'09:00'}}];
 const preview={petName:'Moss',bookingDate:date,bookingTime:'09:00'};
 let pending:any={id:requestId,digest:requestDigest,preferredDate:date,preferredWindow:'afternoon',recordedAt,state:'pending',verification:null};
 const writes:any[]=[];
 const managerView=()=>({...pair,tenantId:tenant,state:'granted',grant:{id:grantId,version:1,expiresAt},
  recipient:{userId:viewer,membershipId,accessId,name:'Household viewer',email:'synthetic@example.test'},preview,sourceDigest:digest,request:pending});
 const ownerView=()=>({tenantId:tenant,recipientId:viewer,grants:[{grantId,expiresAt,preview,request:pending}]});
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import Portal,{PetOwnerTimingDesk} from './src/components/industry/PetOwnerTiming';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(location.pathname==='/owner'?<Portal/>:<PetOwnerTimingDesk tenantId={"+JSON.stringify(tenant)+"} records={"+JSON.stringify(records)+"} ready reload={()=>{}}/>);"},
  bundle:true,write:false,outfile:'pet-timing-withdraw-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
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
   if(url.pathname===path+'/admin'&&method==='GET')return answer(managerView());
   if(url.pathname===path&&method==='GET')return answer(ownerView());
   if(url.pathname===path+'/correct'&&method==='POST'){
    const command=req.postDataJSON();writes.push(command);expect(command).toEqual({grantId,requestId,requestDigest,preferredDate:date,preferredWindow:'evening',confirmed:true});
    pending={...pending,digest:'c'.repeat(64),preferredWindow:'evening',correction:{id:'00000000-0000-4000-8000-000000000012',priorDate:date,priorWindow:'afternoon',recordedAt}};return route.abort('failed');
   }
   if(url.pathname===path+'/admin'&&method==='POST'&&scenario==='decline'){
    const command=req.postDataJSON();writes.push(command);expect(command).toEqual({action:'decline',grantId,requestId,requestDigest:'c'.repeat(64),reason:'requested_window_unavailable',confirmed:true});
    pending={...pending,state:'declined',decline:{id:receiptId,reason:'requested_window_unavailable',recordedAt}};return route.abort('failed');
   }
   if(url.pathname===path+'/withdraw'&&method==='POST'){
    const command=req.postDataJSON();writes.push(command);
    expect(command).toEqual({grantId,requestId,requestDigest:'c'.repeat(64),confirmed:true});
    pending={...pending,state:'withdrawn',withdrawal:{id:receiptId,recordedAt}};return route.abort('failed');
   }
   return answer({error:'Not available'},404);
  });
 };
 try{
  await setup(page);await setup(customer);await page.setViewportSize({width:1280,height:900});
  await page.goto(origin+'/manager');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  const desk=page.getByRole('region',{name:'Private household timing authorization'});
  await expect(desk).toBeVisible();
  await desk.getByLabel('Exact booked visit').selectOption(visitId);await desk.getByLabel('Existing household account user ID').fill(viewer);
  await desk.getByRole('button',{name:'Check recipient and booking'}).click();
  await expect(desk.getByRole('button',{name:'Verify into staff intake'})).toBeVisible();
  await customer.goto(origin+'/owner');await customer.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  await customer.getByRole('button',{name:'Load my timing authorizations'}).click();
  const card=customer.getByRole('article',{name:'Timing request for Moss'});
  await expect(card).toContainText('Submitted, pending staff verification');
  const correction=card.getByRole('form',{name:'Correct pending timing request'});
  await correction.getByLabel('Preferred time window').selectOption('evening');
  await correction.getByRole('button',{name:'Correct pending timing preference'}).click();expect(writes).toHaveLength(0);
  await correction.getByRole('checkbox').check();await correction.getByRole('button',{name:'Correct pending timing preference'}).click();
  await expect(customer.getByRole('status')).toContainText('Exact corrected timing preference recorded');await expect(card).toContainText('Corrected from');await expect(correction).toHaveCount(0);
  await desk.getByRole('button',{name:'Check recipient and booking'}).click();await expect(desk).toContainText('Evening');
  const form=card.getByRole('form',{name:'Withdraw pending timing request'});
  if(scenario==='withdraw'){
    await form.getByRole('button',{name:'Withdraw timing request'}).click();expect(writes).toHaveLength(1);
    await form.getByRole('checkbox').check();await form.getByRole('button',{name:'Withdraw timing request'}).click();
    await expect(customer.getByRole('status')).toContainText('Exact withdrawal receipt recorded');
    await expect(card).toContainText('The original appointment is unchanged');
  }else{
    await desk.getByLabel('Customer-safe decline reason').selectOption('requested_window_unavailable');
    await desk.getByLabel(/Decline this exact pending request/).check();
    await desk.getByRole('button',{name:'Decline pending timing request'}).click();
    await expect(desk.getByRole('status')).toContainText('Exact timing request declined');
    await customer.getByRole('button',{name:'Load my timing authorizations'}).click();
    await expect(card).toContainText('Requested time window unavailable');
    await expect(card).toContainText('Your original appointment remains unchanged');
  }
  await expect(card).toContainText(receiptId);await expect(form).toHaveCount(0);expect(writes).toHaveLength(2);
  await desk.getByRole('button',{name:'Check recipient and booking'}).click();
  await expect(desk).toContainText(receiptId);
  await expect(desk.getByRole('button',{name:'Verify into staff intake'})).toHaveCount(0);
  await expect(card).toContainText(date+' at 09:00');
  expect(await customer.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 }finally{await phone.close();}
});
