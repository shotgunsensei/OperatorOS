import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

for(const classKind of ['series','standalone'] as const)test('phone manager reviews every exact seat, confirms atomic closeout and recovers without a second post ('+classKind+')',async({page})=>{
 const origin='http://127.0.0.1:42643',path='/api/modules/pet-service-manager/industry-operations/class-closeout';
 const ids=Array.from({length:10},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const [tenant,manager,classId,seriesId,first,second,pet1,pet2,house,receiptId]=ids;
 const recordedAt=new Date().toISOString(),reviewDigest='b'.repeat(64);
 const base={tenantId:tenant,version:1,updatedAt:recordedAt};
 const session={...base,id:classId,kind:'group_class',status:'open',title:'Synthetic class',data:{classLabel:'Synthetic class',...(classKind==='series'?{seriesId}:{}),date:'2026-01-01',startTime:'09:00',duration:45,capacity:2,timeZone:'UTC',startsAtUtc:'2026-01-01T09:00:00.000Z'}};
 const pets=[{...base,id:pet1,kind:'pet_profile',status:'active',title:'First pet',data:{householdId:house}},{...base,id:pet2,kind:'pet_profile',status:'active',title:'Second pet',data:{householdId:house}}];
 const household={...base,id:house,kind:'household',status:'active',title:'Household A',data:{}};
 const seats=[{...base,id:first,kind:'class_enrollment',status:'reserved',title:'Class reservation',data:{classId,petId:pet1}},{...base,id:second,kind:'class_enrollment',status:'reserved',title:'Class reservation',data:{classId,petId:pet2}}];
 const records=[session,household,...pets,...seats];
 const preview={tenantId:tenant,classId,classVersion:1,reviewDigest,withdrawn:0,seats:[{seatId:first,version:1,petId:pet1,petLabel:'First pet',householdLabel:'Household A',arrival:{state:'recorded',recordedAt:'2026-01-01T08:55:00Z'}},{seatId:second,version:1,petId:pet2,petLabel:'Second pet',householdLabel:'Household A',arrival:{state:'none',recordedAt:null}}]};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {PetGroupClasses} from './src/components/industry/PetGroupClasses';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");const records="+JSON.stringify(records)+";const pets="+JSON.stringify(pets)+";const store={canManage:true,records,refreshRequired:false,working:false,reload:()=>window.__reloads=(window.__reloads||0)+1};createRoot(document.getElementById('root')!).render(<PetGroupClasses store={store as any} pets={pets as any} tenantId="+JSON.stringify(tenant)+" canWrite ready/>);"},
  bundle:true,write:false,outfile:'pet-class-closeout-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){
   b.onResolve({filter:/components\/(AuthProvider|TenantProvider)$/},args=>({path:args.path.endsWith('AuthProvider')?'auth':'tenant',namespace:'fixture'}));
   b.onLoad({filter:/.*/,namespace:'fixture'},args=>({loader:'js',contents:args.path==='auth'?
    "const user={id:"+JSON.stringify(manager)+"};const auth={user,loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};export default function Provider({children}){return children};":
    "const t={id:"+JSON.stringify(tenant)+",name:'Synthetic tenant'};export function useTenant(){return {activeTenant:t,activeRole:'owner',loading:false,tenants:[t]}};export default function Provider({children}){return children};"}));
  }}]});
 let receipt:any=null;let writes=0,reads=0;
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/manager')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  const answer=(json:any,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private, no-store'}});
  if(url.pathname===path+'/preview'){expect(Object.fromEntries(url.searchParams)).toEqual({classId,classVersion:'1'});return answer(preview);}
  if(url.pathname===path&&req.method()==='POST'){
   writes++;const p=req.postDataJSON();expect(p).toMatchObject({classId,classVersion:1,reviewDigest,confirmed:true,choices:[{seatId:first,version:1,outcome:'attended'},{seatId:second,version:1,outcome:'no_show'}]});
   receipt={classId,classVersion:1,commandId:p.commandId,reviewDigest,id:receiptId,recordedAt,choices:p.choices,withdrawn:0,classCompletedVersion:2};return route.abort('failed');
  }
  if(url.pathname===path+'/receipt'){
   reads++;expect(Object.fromEntries(url.searchParams)).toEqual({classId,classVersion:'1',commandId:receipt.commandId,reviewDigest});return answer({tenantId:tenant,receipt});
  }
  return answer({error:'Not available'},404);
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin+'/manager');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByRole('button',{name:'Show class roster'}).click();
 const desk=page.getByRole('region',{name:'Complete reviewed class roster'});
 await desk.getByRole('button',{name:'Review current roster for closeout'}).click();
 await expect(desk).toContainText('2 unresolved reservations');
 const commit=desk.getByRole('button',{name:'Record outcomes and complete class'});
 await expect(commit).toBeDisabled();await expect(desk).toContainText('This is not proof of attendance.');await expect(desk.getByRole('group',{name:/First pet/}).getByRole('radio',{name:'No-show'})).toBeDisabled();await desk.getByRole('group',{name:'First pet · Household A'}).getByRole('radio',{name:'Attended'}).check();
 await expect(commit).toBeDisabled();await desk.getByRole('group',{name:'Second pet · Household A'}).getByRole('radio',{name:'No-show'}).check();
 await expect(commit).toBeDisabled();await desk.getByRole('checkbox').check();await commit.click();
 await expect(desk.getByRole('article')).toContainText('2 exact outcomes recorded; class completed.');
 await expect(desk.getByRole('article')).toContainText(receiptId);
 expect(writes).toBe(1);expect(reads).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 await page.screenshot({path:test.info().outputPath('pet09-'+classKind+'-390px.png')});
});
