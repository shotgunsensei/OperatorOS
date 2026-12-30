import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px manager corrects pending multi-pet intake without copying acknowledgement and recovers receipt',async({page})=>{
 const ids=Array.from({length:9},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const [tenant,actor,houseId,petId,secondPetId,waiverId,intakeId,newIntakeId,receiptId]=ids;
 const origin='http://127.0.0.1:42653',path='/api/modules/pet-service-manager/industry-operations/intake-correction';
 const base={tenantId:tenant,version:1,status:'active',updatedAt:new Date().toISOString()};
 const house={...base,id:houseId,title:'Synthetic home',kind:'household',data:{}};
 const pets=[{...base,id:petId,title:'Moss',kind:'pet_profile',data:{householdId:houseId}},{...base,id:secondPetId,title:'Fern',kind:'pet_profile',data:{householdId:houseId}}];
 const waiver={...base,id:waiverId,title:'Edition 1',kind:'waiver_edition',status:'published',data:{revision:1,terms:'Synthetic terms'}};
 const intake={...base,id:intakeId,title:'Pending intake',kind:'household_intake',status:'pending',data:{householdId:houseId,waiverId,petIds:JSON.stringify([petId,secondPetId]),service:'training',
  contactName:'PRIVATE original',contactPhone:'+12025550101',privateNote:'PRIVATE prior note'}};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import {createRoot} from 'react-dom/client';import {PetHouseholdIntake} from './src/components/industry/PetHouseholdIntake';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");const records="+JSON.stringify([house,...pets,waiver,intake])+";const store={canManage:true,records,working:false,refreshRequired:false,reload:()=>{}};createRoot(document.getElementById('root')!).render(<PetHouseholdIntake store={store} households={"+JSON.stringify([house])+"} pets={"+JSON.stringify(pets)+"} ready canWrite/>);"},
  bundle:true,write:false,outfile:'intake-correction-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/(AuthProvider|TenantProvider)$/},args=>({path:args.path.endsWith('AuthProvider')?'auth':'tenant',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},args=>({loader:'js',contents:args.path==='auth'?
   "const auth={user:{id:"+JSON.stringify(actor)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};export default function Provider({children}){return children};":
   "const t={id:"+JSON.stringify(tenant)+",name:'Synthetic tenant'};export function useTenant(){return {activeTenant:t,activeRole:'owner',loading:false,tenants:[t]}};export default function Provider({children}){return children};"}));}}]});
 let receipt:any=null,writes=0,reads=0;
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private,no-store'}});
  if(url.pathname===path&&req.method()==='POST'){writes++;const body=req.postDataJSON();
   expect(body).toEqual({intakeId,intakeVersion:1,waiverId,waiverVersion:1,commandId:body.commandId,contactName:'Fresh contact',contactPhone:'+12025550102',privateNote:'Fresh private note',confirmed:true});
   receipt={intakeId,intakeVersion:1,waiverId,waiverVersion:1,commandId:body.commandId,newIntakeId,receiptId,petCount:2,currentReplacementStatus:'pending',currentReplacementVersion:1,recordedAt:new Date().toISOString()};return route.abort('failed');}
  if(url.pathname===path+'/receipt'){reads++;expect(url.searchParams.get('intakeId')).toBe(intakeId);return answer({tenantId:tenant,receipt});}
  return answer({error:'Not available'},404);
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Household intake and waiver',{exact:true}).click();await page.getByLabel('Intake household').selectOption(houseId);
 const desk=page.getByLabel('Correct exact pending intake');await desk.getByText('Correct pending intake contact details or add omitted pets',{exact:true}).click();
 const form=desk.getByRole('form',{name:'New contact details'});
 await expect(form.getByLabel('Corrected contact name')).toHaveValue('');await expect(form.getByLabel('Corrected contact phone')).toHaveValue('');
 await form.getByLabel('Corrected contact name').fill('Fresh contact');await form.getByLabel('Corrected contact phone').fill('+12025550102');await form.getByLabel('Fresh private intake note (optional)').fill('Fresh private note');
 await form.getByRole('button',{name:'Save corrected pending intake'}).click();expect(writes).toBe(0);
 await form.getByRole('checkbox').check();await form.getByRole('button',{name:'Save corrected pending intake'}).click();
 const saved=desk.getByRole('region',{name:'Recorded intake correction'});await expect(saved).toContainText(receiptId);await expect(saved).toContainText('2 pets retained');
 await expect(desk.getByRole('status')).toContainText('Fresh acknowledgement is still required');await expect(form).toHaveCount(0);
 await expect(saved).not.toContainText('+12025550102');expect(writes).toBe(1);expect(reads).toBe(1);
 await desk.getByRole('button',{name:'Reopen intake correction receipt'}).click();await expect(saved).toContainText(newIntakeId);expect(writes).toBe(1);expect(reads).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
