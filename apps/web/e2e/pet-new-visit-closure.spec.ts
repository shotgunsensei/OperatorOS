import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('desktop manager declines exact pending request and phone owner withdraws a different reviewed request with lost response recovery',async({page,browser})=>{
 const origin='http://127.0.0.1:42643',path='/api/modules/pet-service-manager/industry-operations/owner-new-visit';
 const ids=Array.from({length:15},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const [tenant,manager,viewer,householdId,petId,secondPet,membershipId,accessId,firstGrant,secondGrant,firstRequest,secondRequest,revision,firstReceipt,secondReceipt]=ids;
 const digest='a'.repeat(64),requestDigest='b'.repeat(64),date='2027-12-05',recordedAt=new Date().toISOString(),expiresAt=new Date(Date.now()+86400000).toISOString();
 const pair={householdId,householdVersion:1,petId,petVersion:1,recipientId:viewer};
 const base={tenantId:tenant,version:1,updatedAt:recordedAt,status:'active'};
 const records=[{...base,id:householdId,kind:'household',title:'Household',data:{}},
  {...base,id:petId,kind:'pet_profile',title:'First pet',data:{householdId}},{...base,id:secondPet,kind:'pet_profile',title:'Second pet',data:{householdId}}];
 const request=(id:string,state:string,review:null|{id:string;recordedAt:string})=>({id,digest:requestDigest,serviceType:'walking',preferredDate:date,preferredTime:'09:00',recordedAt,state,review,booking:null});
 let first:any=request(firstRequest,'pending',null),second:any=request(secondRequest,'reviewed_for_draft',{id:revision,recordedAt});
 const writes:any[]=[];let proofGets=0;
 const managerView=()=>({...pair,tenantId:tenant,state:'granted',grant:{id:firstGrant,version:1,expiresAt},
  recipient:{userId:viewer,membershipId,accessId,name:'Household viewer',email:'synthetic@example.test'},preview:{petName:'First pet'},sourceDigest:digest,request:first});
 const ownerView=()=>({tenantId:tenant,recipientId:viewer,grants:[
  {grantId:firstGrant,expiresAt,preview:{petName:'First pet'},request:first},
  {grantId:secondGrant,expiresAt,preview:{petName:'Second pet'},request:second}]});
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import Portal,{PetNewVisitDesk} from './src/components/industry/PetNewVisitRequest';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(location.pathname==='/owner'?<Portal/>:<PetNewVisitDesk tenantId={"+JSON.stringify(tenant)+"} records={"+JSON.stringify(records)+"} ready canPrefill onPrefill={()=>true}/>);"},
  bundle:true,write:false,outfile:'pet-new-visit-closure-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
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
   if(url.pathname===path+'/admin'&&method==='POST'){
    const command=req.postDataJSON();writes.push(command);
    expect(command).toEqual({action:'decline',grantId:firstGrant,requestId:firstRequest,requestDigest,reviewId:null,reason:'schedule_unavailable',confirmed:true});
    first={...first,state:'declined',closure:{id:firstReceipt,reason:command.reason,recordedAt,reviewId:null}};return route.abort('failed');
   }
   if(url.pathname===path+'/admin/closure-receipt'&&method==='GET'){
    proofGets++;expect(Object.fromEntries(url.searchParams)).toEqual({grantId:firstGrant,requestId:firstRequest,requestDigest,reviewId:'',reason:'schedule_unavailable'});
    return answer({tenantId:tenant,grantId:firstGrant,requestId:firstRequest,requestDigest,reviewId:null,reason:'schedule_unavailable',closure:first.closure});
   }
   if(url.pathname===path&&method==='GET')return answer(ownerView());
   if(url.pathname===path+'/withdraw'&&method==='POST'){
    const command=req.postDataJSON();writes.push(command);
    expect(command).toEqual({grantId:secondGrant,requestId:secondRequest,requestDigest,reviewId:revision,confirmed:true});
    second={...second,state:'withdrawn',closure:{id:secondReceipt,reason:'owner_withdrew',recordedAt,reviewId:revision}};return route.abort('failed');
   }
   return answer({error:'Not available'},404);
  });
 };
 try{
  await setup(page);await setup(customer);await page.setViewportSize({width:1280,height:900});
  await page.goto(origin+'/manager');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  const desk=page.getByRole('region',{name:'Household new visit request desk'});
  await expect(desk).toBeVisible();
  await desk.getByLabel('Exact household pet').selectOption(petId);await desk.getByLabel('Existing household account ID for new visit').fill(viewer);
  await desk.getByRole('button',{name:'Check recipient and pet'}).click();
  await expect(desk.getByText('Pending staff review. No appointment reserved.')).toBeVisible();
  const decline=desk.getByRole('button',{name:'Decline exact request'});await expect(decline).toBeDisabled();
  await desk.getByLabel('Reason for declining this request').selectOption('schedule_unavailable');await expect(decline).toBeDisabled();
  await desk.getByLabel(/Close this exact unbooked request as declined/).check();await decline.click();
  await expect(desk.getByRole('status')).toContainText('Exact decline receipt recorded');
  await expect(desk.getByText(/Staff declined this request: Requested schedule unavailable/)).toBeVisible();
  await expect(desk.getByRole('button',{name:'Record draft review'})).toHaveCount(0);
  await expect(decline).toHaveCount(0);expect(proofGets).toBe(1);expect(writes).toHaveLength(1);
  await customer.goto(origin+'/owner');await customer.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  await customer.getByRole('button',{name:'Load my new visit authorizations'}).click();
  const declined=customer.getByRole('article',{name:'New visit request for First pet'});
  const pending=customer.getByRole('article',{name:'New visit request for Second pet'});
  await expect(declined).toContainText(firstReceipt);await expect(declined.getByRole('button',{name:'Withdraw exact request'})).toHaveCount(0);
  await expect(pending).toContainText('Reviewed for a staff booking draft');
  const withdraw=pending.getByRole('button',{name:'Withdraw exact request'});await expect(withdraw).toBeDisabled();
  await pending.getByRole('checkbox').check();await withdraw.click();
  await expect(customer.getByRole('status')).toContainText('Exact withdrawal receipt recorded');
  await expect(pending).toContainText('The household withdrew this unbooked request');await expect(pending).toContainText(secondReceipt);
  await expect(withdraw).toHaveCount(0);expect(writes).toHaveLength(2);
  expect(await customer.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
 }finally{await phone.close();}
});