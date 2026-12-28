import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('group class roster manager reviews exact replacement capacity, confirms and recovers once on phone',async({page})=>{
 const origin='http://127.0.0.1:42643',path='/api/modules/pet-service-manager/industry-operations/class-transfer';
 const ids=Array.from({length:10},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const [tenant,manager,sourceClassId,targetClassId,seatId,petId,houseId,replacementId,receiptId]=ids;
 const now=new Date().toISOString(),reviewDigest='b'.repeat(64),sourceDate='2099-01-02',targetDate='2099-01-03';
 const base={tenantId:tenant,version:1,updatedAt:now},classData={classLabel:'Recall class',startTime:'10:00',duration:45,capacity:2};
 const session={...base,id:sourceClassId,kind:'group_class',status:'open',title:'Recall class',data:{...classData,date:sourceDate}};
 const target={...session,id:targetClassId,data:{...classData,date:targetDate}};
 const pet={...base,id:petId,kind:'pet_profile',status:'active',title:'Moss',data:{householdId:houseId}},house={...base,id:houseId,kind:'household',status:'active',title:'Home A',data:{}};
 const seat={...base,id:seatId,kind:'class_enrollment',status:'reserved',title:'Class reservation',data:{classId:sourceClassId,petId}};
 const pin={seatId,seatVersion:1,sourceClassId,sourceClassVersion:1,targetClassId,targetClassVersion:1};
 const preview={tenantId:tenant,...pin,petId,petLabel:'Moss',householdLabel:'Home A',sourceLabel:'Recall class',sourceDate,sourceTime:'10:00',targetLabel:'Recall class',targetDate,targetTime:'10:00',sourceReserved:1,targetReserved:0,targetCapacity:2,prerequisite:null,reviewDigest};
 let receipt:any=null,writes=0,reads=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {PetGroupClasses} from './src/components/industry/PetGroupClasses';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");const records="+JSON.stringify([session,target,house,pet,seat])+";const pets="+JSON.stringify([pet])+";const store={canManage:true,records,refreshRequired:false,working:false,reload:()=>window.__reloads=(window.__reloads||0)+1};createRoot(document.getElementById('root')!).render(<PetGroupClasses store={store as any} pets={pets as any} tenantId="+JSON.stringify(tenant)+" canWrite ready/>);"},
  bundle:true,write:false,outfile:'pet-class-transfer-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'\"test\"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/(AuthProvider|TenantProvider)$/},args=>({path:args.path.endsWith('AuthProvider')?'auth':'tenant',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},args=>({loader:'js',contents:args.path==='auth'?
   "const user={id:"+JSON.stringify(manager)+"};const auth={user,loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};export default function Provider({children}){return children};":
   "const t={id:"+JSON.stringify(tenant)+",name:'Synthetic tenant'};export function useTenant(){return {activeTenant:t,activeRole:'owner',loading:false,tenants:[t]}};export default function Provider({children}){return children};"}));}}]});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/manager')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private, no-store'}});
  if(url.pathname===path+'/preview'){expect(req.postDataJSON()).toEqual(pin);return answer(preview);}
  if(url.pathname===path+'/commit'){writes++;const p=req.postDataJSON();expect(p).toEqual({...pin,commandId:p.commandId,reviewDigest,confirmed:true});
   receipt={...pin,commandId:p.commandId,reviewDigest,receiptId,petId,replacementId,recordedAt:now,sourceLabel:'Recall class',sourceDate,targetLabel:'Recall class',targetDate,sourceCancelledVersion:2,replacementVersion:1,currentReplacementStatus:'reserved',currentReplacementVersion:1};return route.abort('failed');}
  if(url.pathname===path+'/receipt'){reads++;expect(url.searchParams.get('commandId')).toBe(receipt.commandId);return answer({tenantId:tenant,receipt});}
  return answer({error:'Not available'},404);
 });
 await page.setViewportSize({width:1280,height:900});await page.goto(origin+'/manager');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByRole('button',{name:'Show class roster'}).first().click();await page.getByText('Transfer reservation to alternative class').click();
 await page.getByLabel('Alternative class').selectOption(targetClassId+':1');await page.getByRole('button',{name:'Review exact class transfer'}).click();
 const plan=page.getByRole('region',{name:'Exact class transfer plan'});await expect(plan).toContainText('Moss | Home A');await expect(plan).toContainText('after transfer 1/2');
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 await expect(page.getByRole('button',{name:'Commit atomic class transfer'})).toBeDisabled();await plan.getByRole('checkbox').check();await page.getByRole('button',{name:'Commit atomic class transfer'}).click();
 const saved=page.getByRole('region',{name:'Recorded class transfer receipt'});await expect(saved).toContainText(replacementId);expect(writes).toBe(1);expect(reads).toBe(1);
 await page.getByRole('button',{name:'Reopen transfer receipt'}).click();await expect(saved).toContainText('Current replacement: reserved');expect(writes).toBe(1);expect(reads).toBe(2);
 await saved.getByRole('button',{name:'Refresh native class rosters'}).click();expect(await page.evaluate(()=>Number((window as any).__reloads??0))).toBe(1);
});
