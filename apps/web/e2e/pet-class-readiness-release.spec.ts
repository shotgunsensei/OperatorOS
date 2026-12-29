import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('390px actual roster rechecks one blocked reservation then releases it with exact receipt recovery',async({page})=>{
 const origin='http://127.0.0.1:42651',root='/api/modules/pet-service-manager/industry-operations',path=root+'/class-readiness-release';
 const ids=Array.from({length:7},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const [tenant,manager,classId,reservationId,petId,houseId,receiptId]=ids;
 const now=new Date().toISOString(),reviewDigest='b'.repeat(64),classDate='2099-01-02';
 const base={tenantId:tenant,version:1,updatedAt:now},classData={classLabel:'Recall class',startTime:'10:00',duration:45,capacity:2,date:classDate};
 const session={...base,id:classId,kind:'group_class',status:'open',title:'Recall class',data:classData};
 const pet={...base,id:petId,kind:'pet_profile',status:'active',title:'Moss',data:{householdId:houseId}},house={...base,id:houseId,kind:'household',status:'active',title:'Home A',data:{}};
 const seat={...base,id:reservationId,kind:'class_enrollment',status:'reserved',title:'Class reservation',data:{classId,petId}};
 const pin={classId,classVersion:1,reservationId,reservationVersion:1};
 const preview={tenantId:tenant,...pin,petId,petLabel:'Moss',classLabel:'Recall class',classDate,reasons:['eligibility_not_clear'],reviewDigest};
 let receipt:any=null,writes=0,reads=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {PetGroupClasses} from './src/components/industry/PetGroupClasses';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");const records="+JSON.stringify([session,house,pet,seat])+";const pets="+JSON.stringify([pet])+";const store={canManage:true,records,refreshRequired:false,working:false,reload:()=>window.__reloads=(window.__reloads||0)+1};createRoot(document.getElementById('root')!).render(<PetGroupClasses store={store as any} pets={pets as any} tenantId="+JSON.stringify(tenant)+" canWrite ready/>);"},
  bundle:true,write:false,outfile:'pet-readiness-release-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'\"test\"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/(AuthProvider|TenantProvider)$/},args=>({path:args.path.endsWith('AuthProvider')?'auth':'tenant',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},args=>({loader:'js',contents:args.path==='auth'?
   "const user={id:"+JSON.stringify(manager)+"};const auth={user,loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};export default function Provider({children}){return children};":
   "const t={id:"+JSON.stringify(tenant)+",name:'Synthetic tenant'};export function useTenant(){return {activeTenant:t,activeRole:'owner',loading:false,tenants:[t]}};export default function Provider({children}){return children};"}));}}]});

 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/manager')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private,no-store'}});
  if(url.pathname===root+'/class-readiness')return answer({state:'checked',classId,version:1,time:{date:classDate,localTime:'10:00',timeZone:null},
     entries:[{reservationId,reservationVersion:1,pet:'Moss',verdict:'blocked',reasons:['eligibility_not_clear']}]});
  if(url.pathname===path+'/preview'){expect(req.postDataJSON()).toEqual(pin);return answer(preview);}
  if(url.pathname===path+'/commit'){writes++;expect(req.postDataJSON()).toEqual({...pin,reviewDigest,confirmed:true});
   receipt={...pin,reviewDigest,receiptId,petId,petLabel:'Moss',classLabel:'Recall class',classDate,reasons:['eligibility_not_clear'],recordedAt:now,releasedVersion:2};return route.abort('failed');}
  if(url.pathname===path+'/receipt'){reads++;expect(url.searchParams.get('reservationId')).toBe(reservationId);return answer({tenantId:tenant,receipt});}
  return answer({error:'Not available'},404);
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin+'/manager');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByRole('button',{name:'Show class roster'}).click();
 await page.getByRole('button',{name:'Check reserved roster'}).click();await page.getByRole('button',{name:'Review blocked reservation'}).click();
 const desk=page.getByLabel('Resolve verified blocked class reservation');await desk.getByText('Release with readiness evidence',{exact:true}).click();
 await desk.getByRole('button',{name:'Recheck exact readiness block'}).click();
 const review=desk.getByRole('region',{name:'Reviewed readiness release'});await expect(review).toContainText('Dated eligibility or required intake is not clear');
 const apply=desk.getByRole('button',{name:'Release reviewed blocked reservation'});await expect(apply).toBeDisabled();await review.getByRole('checkbox').check();await apply.click();
 const saved=desk.getByRole('region',{name:'Recorded readiness release'});await expect(saved).toContainText(receiptId);
 await expect(desk.getByRole('status')).toContainText('No attendance, new seat or eligibility change');expect(writes).toBe(1);expect(reads).toBe(1);
 await desk.getByRole('button',{name:'Reopen readiness release receipt'}).click();await expect(saved).toContainText(receiptId);
 expect(writes).toBe(1);expect(reads).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
