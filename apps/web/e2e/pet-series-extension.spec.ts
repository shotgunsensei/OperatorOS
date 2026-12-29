import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('manager extends published private series using current worker and room, exact date review and mobile lost-response recovery',async({page})=>{
 const origin='http://127.0.0.1:42643',path='/api/modules/pet-service-manager/industry-operations/series-extension';
 const ids=Array.from({length:11},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const [tenant,manager,seriesId,petId,workerId,roomId,extensionId,first,second,receiptId,backupId]=ids;
 const recordedAt=new Date().toISOString(),reviewDigest='a'.repeat(64),originalDates=['2027-01-01','2027-01-08'],newDates=['2027-01-15','2027-01-22'];
 const slots=(ds:string[])=>ds.map(date=>({date,startsAtUtc:date+'T09:00:00.000Z'}));
 const row={id:seriesId,tenantId:tenant,version:2,status:'published',kind:'private_visit_series',title:'Weekly care',data:{label:'Weekly care',workerLabel:'Original worker',roomLabel:'Managed room',sessions:2,timeZone:'UTC',packageId:null,startTime:'09:00',duration:30,petId,serviceType:'training',workerQualificationId:workerId,roomId,preview:JSON.stringify(slots(originalDates))}};
 const base={tenantId:tenant,version:1,updatedAt:recordedAt};
 const records=[row,{...base,id:petId,kind:'pet_profile',status:'active',title:'Moss',data:{}},{...base,id:workerId,kind:'worker_qualification',title:'Original worker',status:'qualified',data:{}},
  {...base,id:backupId,kind:'worker_qualification',title:'Backup worker',status:'qualified',data:{}},{...base,id:roomId,kind:'pet_room',title:'Managed room',status:'available',data:{}}];
 const pin={seriesId,seriesVersion:2,startsOn:newDates[0],sessions:2,workerQualificationId:backupId,workerQualificationVersion:1,roomId,roomVersion:1};
 const preview={tenantId:tenant,...pin,petId,petLabel:'Moss',householdLabel:'Home A',serviceType:'training',label:'Weekly care',workerLabel:'Backup worker',roomLabel:'Managed room',startTime:'09:00',duration:30,timeZone:'UTC',preserved:2,lastCurrentDate:originalDates[1],dates:slots(newDates),reviewDigest};
 let receipt:any=null,writes=0,reads=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {PetPrivateVisitSeries} from './src/components/industry/PetPrivateVisitSeries';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");const records="+JSON.stringify(records)+";const store={canManage:true,records,refreshRequired:false,working:false,reload:()=>window.__reloads=(window.__reloads||0)+1};createRoot(document.getElementById('root')!).render(<PetPrivateVisitSeries store={store as any} canWrite ready/>);"},
  bundle:true,write:false,outfile:'pet-series-extension-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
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
   receipt={...pin,commandId:p.commandId,reviewDigest,receiptId,extensionId,extensionVersion:2,petId,serviceType:'training',workerLabel:'Backup worker',roomLabel:'Managed room',startTime:'09:00',timeZone:'UTC',preserved:2,recordedAt,
    visits:slots(newDates).map((d,i)=>({id:[first,second][i],originalDate:d.date,startsAtUtc:d.startsAtUtc,version:1,currentStatus:'booked',currentVersion:1,currentDate:d.date}))};return route.abort('failed');}
  if(url.pathname===path+'/receipt'){reads++;expect(url.searchParams.get('commandId')).toBe(receipt.commandId);return answer({tenantId:tenant,receipt});}
  return answer({error:'Not available'},404);
 });
 await page.setViewportSize({width:1280,height:900});await page.goto(origin+'/manager');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByRole('button',{name:'Review private dates'}).click();await page.getByText('Extend recurring private visits').click();await expect(page.getByLabel('First extension date')).toHaveValue(newDates[0]);
 await page.getByLabel('Additional weekly visits').fill('2');await page.getByLabel('Extension qualified worker').selectOption(backupId+':1');
 await page.getByRole('button',{name:'Review exact extension availability'}).click();
 const plan=page.getByRole('region',{name:'Exact private series extension plan'});await expect(plan).toContainText('Backup worker');await expect(plan).toContainText('2 original appointments preserved');await expect(plan).toContainText(newDates[1]);
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 await expect(page.getByRole('button',{name:'Publish reviewed extension visits'})).toBeDisabled();await plan.getByRole('checkbox').check();await page.getByRole('button',{name:'Publish reviewed extension visits'}).click();
 const saved=page.getByRole('region',{name:'Recorded extension receipt'});await expect(saved).toContainText(extensionId);expect(writes).toBe(1);expect(reads).toBe(1);
 await page.getByRole('button',{name:'Reopen extension receipt'}).click();await expect(saved).toContainText(first);expect(writes).toBe(1);expect(reads).toBe(2);
 await saved.getByRole('button',{name:'Refresh native series and visits'}).click();expect(await page.evaluate(()=>Number((window as any).__reloads??0))).toBe(1);
});
