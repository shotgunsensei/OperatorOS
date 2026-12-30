import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px manager creates whole new household and pending multi-pet intake with one reviewed command',async({page})=>{
 const [tenant,actor,householdId,pet1,pet2,waiverId,intakeId,receiptId,existingPetId]=Array.from({length:9},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42695',path='/api/modules/pet-service-manager/industry-operations/prospect-intake';
 const waiver={tenantId:tenant,id:waiverId,version:1,title:'Edition 1',kind:'waiver_edition',status:'published',data:{revision:1,terms:'Exact synthetic terms'}};
 let p:{waiverId:string;waiverVersion:number;householdName:string;existingHousehold?:{id:string;version:number};existingPets?:{id:string;version:number}[];pets:{name:string;species:string}[];service:string;contactName:string;contactPhone:string;privateNote:string}={waiverId,waiverVersion:1,householdName:'New family',pets:[{name:'Moss',species:'Dog'},{name:'Fern',species:'Cat'}],service:'training',contactName:'Private contact',contactPhone:'919-555-0107',privateNote:'Private note'},reviewDigest='a'.repeat(64);
 const preview=()=>({tenantId:tenant,waiverId,waiverVersion:1,waiverRevision:1,waiverTerms:waiver.data.terms,householdName:p.householdName,...(p.existingHousehold?{existingHousehold:p.existingHousehold}:{}),...(p.existingPets?{existingPets:[{id:existingPetId,version:2,name:'Existing pet',species:'Dog'}]}:{}),pets:p.pets,service:p.service,state:'pending',reviewDigest});
 const existing={tenantId:tenant,id:householdId,version:1,title:'Existing family',kind:'household',status:'active',data:{handoff:''}};
 const existingPet={tenantId:tenant,id:existingPetId,version:2,title:'Existing pet',kind:'pet_profile',status:'active',data:{householdId,species:'Dog'}};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import {createRoot} from 'react-dom/client';import {PetHouseholdIntake} from './src/components/industry/PetHouseholdIntake';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");const records="+JSON.stringify([waiver,existing,existingPet])+";const store={canManage:true,records,working:false,refreshRequired:false,reload:()=>{}};createRoot(document.getElementById('root')!).render(<PetHouseholdIntake store={store} households={"+JSON.stringify([existing])+"} pets={"+JSON.stringify([existingPet])+"} ready canWrite/>);"},
  bundle:true,write:false,outfile:'prospect-intake-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/(AuthProvider|TenantProvider)$/},args=>({path:args.path.endsWith('AuthProvider')?'auth':'tenant',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},args=>({loader:'js',contents:args.path==='auth'?
   "const auth={user:{id:"+JSON.stringify(actor)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};export default function Provider({children}){return children};":
   "const t={id:"+JSON.stringify(tenant)+",name:'Synthetic tenant'};export function useTenant(){return {activeTenant:t,activeRole:'owner',loading:false,tenants:[t]}};export default function Provider({children}){return children};"}));}}]});
 let receipt:any=null,writes=0;
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private,no-store'}});
  if(url.pathname===path+'/preview'){expect(req.postDataJSON()).toEqual(p);return answer(preview());}
  if(url.pathname===path&&req.method()==='POST'){writes++;const cmd=req.postDataJSON();expect(cmd).toEqual({...p,reviewDigest,confirmed:true,commandId:cmd.commandId});
   receipt={waiverId,waiverVersion:1,reviewDigest,commandId:cmd.commandId,receiptId,householdId,householdName:p.householdName,intakeId,currentIntakeStatus:'pending',currentIntakeVersion:1,service:p.service,pets:[...p.pets.map((x,i)=>({petId:i?pet2:pet1,currentName:x.name,currentSpecies:x.species,currentVersion:1})),...(p.existingPets?[{petId:existingPetId,currentName:'Existing pet',currentSpecies:'Dog',currentVersion:2,existingVersion:2}]:[])]};return route.abort('failed');}
  if(url.pathname===path+'/receipt'){expect(url.searchParams.get('commandId')).toBe(receipt.commandId);return answer({tenantId:tenant,receipt});}
  return answer({error:'Not available'},404);
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Household intake and waiver',{exact:true}).click();const desk=page.getByLabel('New client multi-pet intake');await desk.getByText('New client multi-pet intake',{exact:true}).click();
 await desk.getByLabel('New household name').fill(p.householdName);await desk.getByLabel('Pet 1 name').fill('Moss');await desk.getByLabel('Pet 2 name').fill('Fern');await desk.getByLabel('Pet 2 species').selectOption('Cat');
 await desk.getByLabel('New client emergency contact name').fill(p.contactName);await desk.getByLabel('New client emergency contact phone').fill(p.contactPhone);await desk.getByLabel('New client private intake note').fill(p.privateNote);
 await desk.getByRole('button',{name:'Review new household intake'}).click();const review=desk.getByRole('region',{name:'Reviewed new household intake'});await expect(review).toContainText('Fern');await expect(review.getByRole('button',{name:'Create household and pending intake'})).toBeDisabled();
 await review.getByRole('checkbox').check();await review.getByRole('button',{name:'Create household and pending intake'}).click();
 const result=desk.getByRole('region',{name:'Recorded new household intake'});await expect(result).toContainText('2 pets');await expect(result).not.toContainText(p.contactPhone);expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 p={...p,householdName:existing.title,existingHousehold:{id:existing.id,version:1},existingPets:[{id:existingPetId,version:2}],pets:[{name:'Ivy',species:'Dog'},{name:'Ash',species:'Cat'}]};
 await desk.getByLabel('Household for new pets').selectOption(existing.id+':1');
 await desk.getByRole('checkbox',{name:/Existing pet/}).check();
 await desk.getByLabel('Pet 1 name').fill('Ivy');await desk.getByLabel('Pet 2 name').fill('Ash');await desk.getByLabel('Pet 2 species').selectOption('Cat');
 await desk.getByLabel('New client emergency contact name').fill(p.contactName);await desk.getByLabel('New client emergency contact phone').fill(p.contactPhone);await desk.getByLabel('New client private intake note').fill(p.privateNote);
 await desk.getByRole('button',{name:'Review new household intake'}).click();
 await expect(review).toContainText('existing household, pets and waiver records remain unchanged');await expect(review).toContainText('Existing profile unchanged');
 await review.getByRole('checkbox').check();await review.getByRole('button',{name:'Add pets and pending intake'}).click();
 await expect(result).toContainText('3 pets');expect(writes).toBe(2);
});
