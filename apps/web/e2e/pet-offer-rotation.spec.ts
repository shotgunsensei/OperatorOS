import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('390px actual class roster rotates exact elapsed offer to next queued pet and recovers native receipt',async({page})=>{
 const origin='http://127.0.0.1:42693',path='/api/modules/pet-service-manager/industry-operations/offer-rotation';
 const [tenant,manager,classId,entryId,petId,houseId,nextId,pet2Id,receiptId]=Array.from({length:9},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const now=new Date().toISOString(),deadline=new Date(Date.now()-60_000).toISOString(),offerDeadline=new Date(Date.now()+15*60_000).toISOString(),reviewDigest='c'.repeat(64),classDate='2099-01-05';
 const base={tenantId:tenant,version:1,updatedAt:now},session={...base,id:classId,kind:'group_class',status:'open',title:'Recall class',data:{classLabel:'Recall class',startTime:'10:00',duration:45,capacity:1,date:classDate}};
 const pet={...base,id:petId,kind:'pet_profile',status:'active',title:'Moss',data:{householdId:houseId}},pet2={...pet,id:pet2Id,title:'Fern'},house={...base,id:houseId,kind:'household',status:'active',title:'Home A',data:{}};
 const entry={...base,id:entryId,version:2,kind:'class_waitlist',status:'offered',title:'Waitlist entry',data:{classId,petId,queuePosition:1,offerExpiresAt:deadline}};
 const nextEntry={...base,id:nextId,kind:'class_waitlist',status:'queued',title:'Waitlist entry',data:{classId,petId:pet2Id,queuePosition:2}};
 const pin={classId,classVersion:1},expired={entryId,version:2,position:1,deadline},next={entryId:nextId,version:1,position:2};
 const preview={tenantId:tenant,...pin,classLabel:'Recall class',classDate,expired:[{...expired,petLabel:'Moss'}],next:{...next,petLabel:'Fern'},offerMinutes:15,reviewDigest};
 let receipt:any=null,writes=0,reads=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {PetGroupClasses} from './src/components/industry/PetGroupClasses';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");const records="+JSON.stringify([session,house,pet,pet2,entry,nextEntry])+";const pets="+JSON.stringify([pet,pet2])+";const store={canManage:true,records,refreshRequired:false,working:false,reload:()=>window.__reloads=(window.__reloads||0)+1};createRoot(document.getElementById('root')!).render(<PetGroupClasses store={store as any} pets={pets as any} tenantId="+JSON.stringify(tenant)+" canWrite ready/>);"},
  bundle:true,write:false,outfile:'pet-offer-rotation-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'\"test\"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/(AuthProvider|TenantProvider)$/},args=>({path:args.path.endsWith('AuthProvider')?'auth':'tenant',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},args=>({loader:'js',contents:args.path==='auth'?
   "const user={id:"+JSON.stringify(manager)+"};const auth={user,loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};export default function Provider({children}){return children};":
   "const t={id:"+JSON.stringify(tenant)+",name:'Synthetic tenant'};export function useTenant(){return {activeTenant:t,activeRole:'owner',loading:false,tenants:[t]}};export default function Provider({children}){return children};"}));}}]});

 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/manager')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private,no-store'}});
  if(url.pathname===path+'/preview'){expect(req.postDataJSON()).toEqual(pin);return answer(preview);}
  if(url.pathname===path&&req.method()==='POST'){writes++;const cmd=req.postDataJSON();expect(cmd).toEqual({...pin,reviewDigest,commandId:cmd.commandId,confirmed:true});
   receipt={...pin,reviewDigest,receiptId,commandId:cmd.commandId,recordedAt:now,expired:[expired],offered:{...next,deadline:offerDeadline,currentStatus:'offered',currentVersion:2}};return route.abort('failed');}
  if(url.pathname===path+'/receipt'){reads++;expect(url.searchParams.get('commandId')).toBe(receipt.commandId);return answer({tenantId:tenant,receipt});}
  return answer({error:'Not available'},404);
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin+'/manager');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByRole('button',{name:'Show class roster'}).first().click();
 const desk=page.getByLabel('Rotate expired offers to next queued pet');await desk.getByText('Rotate expired offers to next queued pet',{exact:true}).click();
 await desk.getByRole('button',{name:'Review next waitlist offer'}).click();
 const plan=desk.getByRole('region',{name:'Reviewed queue rotation'});await expect(plan).toContainText('Moss');await expect(plan).toContainText('Next offer: #2 Fern');
 const apply=desk.getByRole('button',{name:'Record expiry and offer next seat'});await expect(apply).toBeDisabled();await plan.getByRole('checkbox').check();await apply.click();
 await expect(desk.getByRole('region',{name:'Recorded waitlist offer rotation'})).toContainText(receiptId);
 await expect(desk.getByRole('status')).toContainText('one new native 15-minute hold');expect(writes).toBe(1);expect(reads).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
