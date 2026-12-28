import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('completed class manager releases exact attendance and phone household reads only released result',async({page,browser})=>{
 const origin='http://127.0.0.1:42643',classPath='/api/modules/pet-service-manager/industry-operations/owner-class',path=classPath+'/attendance';
 const ids=Array.from({length:11},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const [tenant,manager,viewer,householdId,petId,classId,enrollmentId,membershipId,accessId,grantId,foreign]=ids;
 const digest='a'.repeat(64),issuedAt=new Date().toISOString(),expiresAt=new Date(Date.now()+86400000).toISOString();
 const preview={petName:'Exact pet',className:'Completed skills',date:'2026-12-01',time:'09:00',timeZone:'UTC',duration:45,startsAtUtc:'2026-12-01T09:00:00.000Z',outcome:'attended'};
 const pair={householdId,householdVersion:1,petId,petVersion:1,classId,classVersion:2,enrollmentId,enrollmentVersion:2,recipientId:viewer};
 const base={tenantId:tenant,version:1,updatedAt:issuedAt,status:'active'};
 const session={...base,id:classId,kind:'group_class',status:'completed',version:2,title:'Completed skills',data:{seriesId:'series',date:preview.date,startTime:preview.time,duration:45}};
 const records=[session,{...base,id:householdId,kind:'household',title:'Exact household',data:{handoff:'PRIVATE notes'}},
  {...base,id:petId,kind:'pet_profile',title:'Exact pet',data:{householdId,handling:'PRIVATE behavior'}},
  {...base,id:enrollmentId,kind:'class_enrollment',version:2,status:'attended',title:'Exact seat',data:{classId,petId}},
  {...base,id:foreign,kind:'class_enrollment',version:2,status:'reserved',title:'Not resolved',data:{classId,petId}}];
 let granted=false,revoked=false;const writes:any[]=[];
 const managerView=()=>({...pair,tenantId:tenant,state:granted&&!revoked?'granted':'available',
  grant:granted&&!revoked?{id:grantId,version:1,expiresAt,enrollmentId,recipientId:viewer}:null,
  recipient:{userId:viewer,membershipId,accessId,name:'Exact viewer',email:'synthetic@example.test'},preview,sourceDigest:digest});
 const ownerView=()=>({tenantId:tenant,recipientId:viewer,reports:granted&&!revoked?[{grantId,issuedAt,expiresAt,preview}]:[]});
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import Portal,{PetAttendanceReleaseDesk} from './src/components/industry/PetOwnerClass';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(location.pathname==='/owner'?<Portal/>:<PetAttendanceReleaseDesk tenantId={"+JSON.stringify(tenant)+"} records={"+JSON.stringify(records)+"} session={"+JSON.stringify(session)+"} ready/>);"},
  bundle:true,write:false,outfile:'pet-attendance-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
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
   if(url.pathname===classPath+'/admin/availability')return answer({tenantId:tenant,enabled:true});
   if(url.pathname===path+'/admin'&&method==='GET')return answer(managerView());
   if(url.pathname===path+'/admin'&&method==='POST'){
    const command=req.postDataJSON();writes.push(command);
    if(command.action==='grant'){
     expect(command).toEqual({action:'grant',...pair,membershipId,accessId,sourceDigest:digest,confirmed:true});granted=true;return route.abort('failed');
    }
    if(command.action==='revoke'){
     expect(command).toEqual({action:'revoke',grantId,enrollmentId,recipientId:viewer,expectedVersion:1,confirmed:true});revoked=true;return route.abort('failed');
    }
   }
   if(url.pathname===path+'/admin/revocation'&&method==='GET')return revoked?answer({tenantId:tenant,grantId,enrollmentId,recipientId:viewer,version:2,state:'revoked'}):answer({},404);
   if(url.pathname===path&&method==='GET')return answer(ownerView());
   if(url.pathname===classPath&&method==='GET')return answer({tenantId:tenant,recipientId:viewer,grants:[]});
   return answer({error:'Not available'},404);
  });
 };
 try{
  await setup(page);await setup(customer);await page.setViewportSize({width:1280,height:900});
  await customer.goto(origin+'/owner');await customer.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  const reports=customer.getByRole('region',{name:'My completed class attendance reports'});
  await reports.getByRole('button',{name:'Load my completed class reports'}).click();
  await expect(reports).toContainText('No current completed class reports');
  await page.goto(origin+'/manager');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  const desk=page.getByRole('region',{name:'Completed class attendance release'});
  await expect(desk).toBeVisible();
  await expect(desk.getByRole('option',{name:/Not resolved/})).toHaveCount(0);
  await desk.getByLabel('Exact completed reservation').selectOption(enrollmentId);await desk.getByLabel('Verified household viewer account ID').fill(viewer);
  await desk.getByRole('button',{name:'Review exact completed attendance'}).click();
  await expect(desk).toContainText('Recorded attendance: Attended');
  await expect(desk.getByRole('button',{name:'Release exact attendance report'})).toBeDisabled();
  await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Release exact attendance report'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact attendance report release is present');
  expect(writes).toHaveLength(1);
  await reports.getByRole('button',{name:'Load my completed class reports'}).click();
  const card=reports.getByRole('article',{name:'Completed class report for Exact pet'});
  await expect(card).toContainText('Recorded attendance: Attended');await expect(card).toContainText(grantId);
  await expect(card).not.toContainText(enrollmentId);await expect(card).not.toContainText('PRIVATE');
  expect(await customer.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
  await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Revoke attendance report access'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact attendance report access revoked');
  await reports.getByRole('button',{name:'Load my completed class reports'}).click();
  await expect(reports).toContainText('No current completed class reports');
  expect(writes).toHaveLength(2);
 }finally{await phone.close();}
});