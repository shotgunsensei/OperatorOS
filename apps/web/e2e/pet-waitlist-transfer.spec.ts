import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('390px group-class manager moves exact ordinary queued entry to fair target tail with receipt recovery',async({page})=>{
 const origin='http://127.0.0.1:42649',path='/api/modules/pet-service-manager/industry-operations/waitlist-transfer';
 const ids=Array.from({length:10},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const [tenant,manager,sourceClassId,targetClassId,entryId,petId,houseId,newEntryId,receiptId]=ids;
 const now=new Date().toISOString(),reviewDigest='b'.repeat(64),sourceDate='2099-01-02',targetDate='2099-01-03';
 const base={tenantId:tenant,version:1,updatedAt:now},classData={classLabel:'Recall class',startTime:'10:00',duration:45,capacity:2};
 const session={...base,id:sourceClassId,kind:'group_class',status:'open',title:'Recall class',data:{...classData,date:sourceDate}};
 const target={...session,id:targetClassId,data:{...classData,date:targetDate}};
 const pet={...base,id:petId,kind:'pet_profile',status:'active',title:'Moss',data:{householdId:houseId}},house={...base,id:houseId,kind:'household',status:'active',title:'Home A',data:{}};
 const entry={...base,id:entryId,kind:'class_waitlist',status:'queued',title:'Waitlist entry',data:{classId:sourceClassId,petId,queuePosition:1}};
 const pin={entryId,entryVersion:1,sourceClassId,sourceClassVersion:1,targetClassId,targetClassVersion:1};
 const preview={tenantId:tenant,...pin,petId,petLabel:'Moss',sourceLabel:'Recall class',sourceDate,targetLabel:'Recall class',targetDate,sourcePosition:1,targetPosition:3,reviewDigest};
 let receipt:any=null,writes=0,reads=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {PetGroupClasses} from './src/components/industry/PetGroupClasses';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");const records="+JSON.stringify([session,target,house,pet,entry])+";const pets="+JSON.stringify([pet])+";const store={canManage:true,records,refreshRequired:false,working:false,reload:()=>window.__reloads=(window.__reloads||0)+1};createRoot(document.getElementById('root')!).render(<PetGroupClasses store={store as any} pets={pets as any} tenantId="+JSON.stringify(tenant)+" canWrite ready/>);"},
  bundle:true,write:false,outfile:'pet-waitlist-transfer-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'\"test\"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/(AuthProvider|TenantProvider)$/},args=>({path:args.path.endsWith('AuthProvider')?'auth':'tenant',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},args=>({loader:'js',contents:args.path==='auth'?
   "const user={id:"+JSON.stringify(manager)+"};const auth={user,loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};export default function Provider({children}){return children};":
   "const t={id:"+JSON.stringify(tenant)+",name:'Synthetic tenant'};export function useTenant(){return {activeTenant:t,activeRole:'owner',loading:false,tenants:[t]}};export default function Provider({children}){return children};"}));}}]});

 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/manager')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private,no-store'}});
  if(url.pathname===path+'/preview'){expect(req.postDataJSON()).toEqual(pin);return answer(preview);}
  if(url.pathname===path+'/commit'){writes++;expect(req.postDataJSON()).toEqual({...pin,reviewDigest,confirmed:true});
   receipt={...pin,reviewDigest,receiptId,petId,newEntryId,recordedAt:now,sourceLabel:'Recall class',sourceDate,targetLabel:'Recall class',targetDate,sourcePosition:1,targetPosition:3,currentTargetStatus:'queued',currentTargetVersion:1};return route.abort('failed');}
  if(url.pathname===path+'/receipt'){reads++;expect(url.searchParams.get('entryId')).toBe(entryId);return answer({tenantId:tenant,receipt});}
  return answer({error:'Not available'},404);
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin+'/manager');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByRole('button',{name:'Show class roster'}).first().click();
 const desk=page.getByLabel('Exact waitlist date transfer');await desk.getByText('Move waiting pet to another class date',{exact:true}).click();
 await desk.getByLabel('Alternative waitlist class').selectOption(targetClassId+':1');await desk.getByRole('button',{name:'Review exact waitlist transfer'}).click();
 const plan=desk.getByRole('region',{name:'Reviewed waitlist transfer'});await expect(plan).toContainText('Moss');await expect(plan).toContainText('New queue position 3');
 const apply=desk.getByRole('button',{name:'Apply reviewed waitlist transfer'});await expect(apply).toBeDisabled();await plan.getByRole('checkbox').check();await apply.click();
 const saved=desk.getByRole('region',{name:'Recorded waitlist transfer'});await expect(saved).toContainText(newEntryId);
 await expect(desk.getByRole('status')).toContainText('No seat held or reserved');expect(writes).toBe(1);expect(reads).toBe(1);
 await desk.getByRole('button',{name:'Reopen waitlist transfer receipt'}).click();await expect(saved).toContainText('Current queued');expect(writes).toBe(1);expect(reads).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
