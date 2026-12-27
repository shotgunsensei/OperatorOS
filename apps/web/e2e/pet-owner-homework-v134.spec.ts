import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('phone household receives only separately released homework and explicitly acknowledges, then manager revokes',async({page})=>{
 const origin='http://127.0.0.1:42644',path='/api/modules/pet-service-manager/industry-operations/owner-reports';
 const [tenant,manager,owner,householdId,petId,visitId,releaseId,memberId,accessId,grantId,receiptId]=Array.from({length:11},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const date='2026-12-27',reportDigest='a'.repeat(64),sourceDigest='b'.repeat(64);
 const report={petName:'Synthetic pet',date,summary:'Practiced settling calmly today.',outcome:'as_planned',outcomeLabel:'Completed as planned'};
 const pair={householdId,householdVersion:1,petId,petVersion:1,visitId,visitVersion:3,recipientId:owner};
 const recipient={userId:owner,membershipId:memberId,accessId,name:'Synthetic owner',email:'owner@example.test'};
 const base={releaseId,reportDigest,purpose:'homework'};
 const content={label:'Calm settle practice',date,edition:1,instructions:'Try two short calm-settle sessions at home.',publicVideo:'https://www.youtube.com/watch?v=abcDEF12345'};
 const expiresAt=new Date(Date.now()+7*86400000).toISOString();let state:'available'|'released'|'revoked'='available',receipt:any=null,mode:'manager'|'owner'='manager',writes=0,reads=0;
 const house={id:householdId,tenantId:tenant,version:1,kind:'household',status:'active',title:'Synthetic household',data:{}};
 const pet={id:petId,tenantId:tenant,version:1,kind:'pet_profile',status:'active',title:'Synthetic pet',data:{householdId}};
 const visit={id:visitId,tenantId:tenant,version:3,kind:'service_booking',status:'completed',title:'Synthetic visit',data:{petId,date,ownerSummary:report.summary,careOutcome:'as_planned'}};
 const render="import React from 'react';import {createRoot} from 'react-dom/client';import PetOwnerReports,{PetOwnerReportRelease} from './src/components/industry/PetOwnerReports';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");const manager=location.pathname==='/manager';createRoot(document.getElementById('root')!).render(manager?<PetOwnerReportRelease tenantId="+JSON.stringify(tenant)+" household={"+JSON.stringify(house)+" as any} pet={"+JSON.stringify(pet)+" as any} visits={"+JSON.stringify([visit])+" as any} ready/>:<PetOwnerReports/>);";
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:render},bundle:true,write:false,outfile:'pet-homework-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-context',setup(b){
   b.onResolve({filter:/components\/(AuthProvider|TenantProvider)$|^next\/link$/},args=>({path:args.path==='next/link'?'link':args.path.endsWith('AuthProvider')?'auth':'tenant',namespace:'fixture'}));
   b.onLoad({filter:/.*/,namespace:'fixture'},args=>({loader:args.path==='link'?'jsx':'js',contents:args.path==='auth'?
    "const user={id:location.pathname==='/manager'?"+JSON.stringify(manager)+":"+JSON.stringify(owner)+"};const auth={user,loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};":
    args.path==='tenant'?"const t={id:"+JSON.stringify(tenant)+",name:'Synthetic tenant'};export function useTenant(){return {activeTenant:t,activeRole:'viewer',loading:false,tenants:[t],switchTenant:()=>Promise.resolve()}};":
    "import React from 'react';export default function Link({href,children}){return <a href={href}>{children}</a>}"}));
  }}]});
 await page.route('**/*',route=>{
  const req=route.request(),u=new URL(req.url());if(u.origin!==origin)return route.abort();
  if(['/manager','/owner'].includes(u.pathname))return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  const answer=(json:any,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private, no-store'}});
  if(u.pathname===path+'/admin/availability')return answer({tenantId:tenant,enabled:true});
  if(u.pathname===path+'/admin'&&req.method()==='GET')return answer({...pair,tenantId:tenant,state:'released',release:{id:releaseId,version:1},recipient,reportDigest,report,receipt:null});
  if(u.pathname===path&&req.method()==='GET')return answer({tenantId:tenant,recipientId:owner,reports:[{releaseId,reportDigest,report,receipt:null}]});
  if(u.pathname===path+'/admin/practice'||u.pathname===path+'/practice'){
   if(req.method()==='POST'){
    writes++;const c=req.postDataJSON();expect(c).toMatchObject({...base,sourceDigest,confirmed:true});
    if(mode==='manager'&&c.action==='release'){expect(c.grantId).toBeUndefined();state='released';}
    else if(mode==='owner'){expect(c.grantId).toBe(grantId);receipt={id:receiptId,recordedAt:new Date().toISOString()};}
    else{expect(c.action).toBe('revoke');expect(c.grantId).toBe(grantId);state='revoked';}
    return route.abort('failed');
   }
   reads++;expect(Object.fromEntries(u.searchParams)).toEqual(base);
   if(mode==='owner'&&state==='available')return answer({...base,state:'none'});
   if(mode==='owner'&&state==='revoked')return answer({error:'Not available'},404);
   if(state==='available')return answer({...base,state,sourceDigest,content});
   return answer({...base,state,sourceDigest,grantId,expiresAt,receipt,...(state==='released'?{content}:{})});
  }
  return answer({error:'Not available'},404);
 });
 await page.setViewportSize({width:390,height:844});
 async function open(as:'manager'|'owner'){
  mode=as;await page.goto(origin+'/'+as);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  if(as==='manager'){
   const desk=page.getByRole('region',{name:'Private household report release'});
   await desk.getByLabel('Completed visit').selectOption(visitId);await desk.getByLabel('Existing household account user ID').fill(owner);
   await desk.getByRole('button',{name:'Check recipient and report'}).click();return page.getByRole('region',{name:'Owner practice release'});
  }
  await page.getByRole('button',{name:'Load my reports'}).click();return page.getByRole('region',{name:'Owner practice handoff'});
 }
 let desk=await open('owner');await desk.getByRole('button',{name:'Check for practice'}).click();await expect(desk).toContainText('No separate release is currently available.');
 await expect(desk.getByText(content.instructions,{exact:true})).toHaveCount(0);
 desk=await open('manager');await desk.getByRole('button',{name:'Check approved practice'}).click();await expect(desk).toContainText(content.instructions);
 const release=desk.getByRole('button',{name:'Release exact practice'});await expect(release).toBeDisabled();await desk.getByRole('checkbox').check();await release.click();
 await expect(desk).toContainText('Exact separate release confirmed. Nothing sent.');expect(writes).toBe(1);
 desk=await open('owner');await desk.getByRole('button',{name:'Check for practice'}).click();await expect(desk).toContainText(content.instructions);
 await expect(desk).toContainText('not that practice was completed');const ack=desk.getByRole('button',{name:'Acknowledge practice'});await expect(ack).toBeDisabled();
 await desk.getByRole('checkbox').check();await ack.click();await expect(desk).toContainText('Exact household acknowledgment recorded.');expect(writes).toBe(2);
 await expect(page.getByRole('button',{name:'Acknowledge report'})).toBeDisabled();
 desk=await open('manager');await desk.getByRole('button',{name:'Check approved practice'}).click();await expect(desk).toContainText('Household acknowledged on');
 await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Revoke exact practice'}).click();await expect(desk).toContainText('Exact purpose access revoked.');
 desk=await open('owner');await desk.getByRole('button',{name:'Check for practice'}).click();await expect(desk).toContainText('No action is confirmed.');
 await expect(desk.getByText(content.instructions,{exact:true})).toHaveCount(0);expect(writes).toBe(3);expect(reads).toBe(8);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
