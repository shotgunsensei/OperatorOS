import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('390px manager reviews exact future series cutoff, closes two occurrences and reopens the recorded receipt after lost response',async({page})=>{
 const origin='http://127.0.0.1:42643',path='/api/modules/pet-service-manager/industry-operations/series-cancellation';
 const ids=Array.from({length:7},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const [tenant,manager,seriesId,first,second,third,receiptId]=ids;
 const dates=['2027-01-01','2027-01-08','2027-01-15'],cutoff=dates[0],reviewDigest='a'.repeat(64),recordedAt=new Date().toISOString();
 const plan=dates.map(date=>({date,startsAtUtc:date+'T09:00:00.000Z'}));
 const row={id:seriesId,tenantId:tenant,version:2,updatedAt:recordedAt,status:'published',kind:'private_visit_series',title:'Weekly care',
  data:{label:'Weekly care',workerLabel:'Internal worker',roomLabel:'Managed room',sessions:3,timeZone:'UTC',packageId:null,startTime:'09:00',preview:JSON.stringify(plan)}};
 const visit=(id:string,index:number,status:string)=>({visitId:id,version:index+1,originalDate:dates[index],date:dates[index],startTime:'09:00',duration:30,status});
 const preserved=[visit(first,0,'completed')],candidates=[visit(second,1,'booked'),visit(third,2,'booked')];
 const pin={seriesId,seriesVersion:2,cutoff};
 let receipt:any=null;const writes:any[]=[];let readCount=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {PetPrivateVisitSeries} from './src/components/industry/PetPrivateVisitSeries';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");const store={canManage:true,records:["+JSON.stringify(row)+"],refreshRequired:false,working:false,reload:()=>window.__reloads=(window.__reloads||0)+1};createRoot(document.getElementById('root')!).render(<PetPrivateVisitSeries store={store as any} canWrite ready/>);"},
  bundle:true,write:false,outfile:'pet-series-cancel-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){
   b.onResolve({filter:/components\/(AuthProvider|TenantProvider)$/},args=>({path:args.path.endsWith('AuthProvider')?'auth':'tenant',namespace:'fixture'}));
   b.onLoad({filter:/.*/,namespace:'fixture'},args=>({loader:'js',contents:args.path==='auth'?
    "const user={id:"+JSON.stringify(manager)+"};const auth={user,loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};export default function Provider({children}){return children};":
    "const t={id:"+JSON.stringify(tenant)+",name:'Synthetic tenant'};export function useTenant(){return {activeTenant:t,activeRole:'owner',loading:false,tenants:[t]}};export default function Provider({children}){return children};"}));
  }}]});
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),method=req.method();if(url.origin!==origin)return route.abort();
  if(url.pathname==='/manager')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  const answer=(json:any,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private, no-store'}});
  if(url.pathname===path+'/preview'&&method==='GET'){
   expect(Object.fromEntries(url.searchParams)).toEqual({seriesId,seriesVersion:'2',cutoff});
   return answer({tenantId:tenant,...pin,timeZone:'UTC',reviewDigest,candidates,preserved});
  }
  if(url.pathname===path&&method==='POST'){
   const command=req.postDataJSON();writes.push(command);expect(command).toMatchObject({...pin,reviewDigest,confirmed:true});expect(command.commandId).toMatch(/^[a-f0-9-]{36}$/);
   receipt={id:receiptId,...pin,reviewDigest,commandId:command.commandId,recordedAt,visits:candidates.map(v=>({...v,status:'cancelled',cancelledVersion:v.version+1}))};
   return route.abort('failed');
  }
  if(url.pathname===path+'/receipt'&&method==='GET'){
   readCount++;expect(Object.fromEntries(url.searchParams)).toEqual({seriesId,seriesVersion:'2',cutoff,reviewDigest,commandId:receipt.commandId});
   return answer({tenantId:tenant,receipt});
  }
  if(url.pathname===path+'/history'&&method==='GET')return answer({tenantId:tenant,seriesId,seriesVersion:2,receipts:receipt?[receipt]:[]});
  return answer({error:'Not available'},404);
 });
 await page.setViewportSize({width:390,height:844});
 async function open(){await page.goto(origin+'/manager');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  await page.getByRole('button',{name:'Review private dates'}).click();}
 await open();
 const desk=page.getByRole('region',{name:'Cancel future private series visits'});
 await expect(desk).toBeVisible();
 await expect(desk.getByRole('button',{name:'Review future cancellation'})).toBeDisabled();
 await desk.getByLabel('Cancel from original scheduled date').selectOption(cutoff);
 await desk.getByRole('button',{name:'Review future cancellation'}).click();
 await expect(desk).toContainText('2 future booked visit(s) will be cancelled. 1 visits will be preserved.');
 const confirm=desk.getByRole('button',{name:'Confirm exact future cancellations'});await expect(confirm).toBeDisabled();
 await desk.getByRole('checkbox').check();await confirm.click();
 await expect(page.getByText('2 exact future visits cancelled. Receipt: '+receiptId)).toBeVisible();
 expect(writes).toHaveLength(1);expect(readCount).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 await open();await desk.getByRole('button',{name:'Load my recorded series cancellations'}).click();
 await expect(desk.getByRole('article')).toContainText(receiptId);
 await expect(desk.getByRole('article')).toContainText('2 visits cancelled');
 expect(writes).toHaveLength(1);
});