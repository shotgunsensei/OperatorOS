import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px manager reviews and books all selected household pets with lost response recovery',async({page})=>{
 const [tenant,manager,home,moss,fern,worker,room,visit1,visit2,receiptId]=Array.from({length:10},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42691',endpoint='/api/modules/pet-service-manager/industry-operations/household-booking',date='2027-01-07';
 const record=(id:string,kind:string,title:string,status:string,data:object={})=>({id,tenantId:tenant,kind,title,status,data,version:1});
 const records=[record(home,'household','Family','active'),record(moss,'pet_profile','Moss','active',{householdId:home}),record(fern,'pet_profile','Fern','active',{householdId:home}),record(worker,'worker_qualification','Trainer','qualified'),record(room,'pet_room','Room','available')];
 const p={householdId:home,petIds:[moss,fern],qualificationId:worker,roomId:room,date,startTime:'09:00',duration:30,timeZone:'America/New_York',serviceType:'walking'};
 const slots=[{petId:moss,petLabel:'Moss',startTime:'09:00',startsAtUtc:date+'T14:00:00Z'},{petId:fern,petLabel:'Fern',startTime:'09:45',startsAtUtc:date+'T14:45:00Z'}],reviewDigest='a'.repeat(64);
 let writes=0,commandId='';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PetMultipetBooking} from './src/components/industry/PetMultipetBooking';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetMultipetBooking tenantId="+JSON.stringify(tenant)+" ready records={"+JSON.stringify(records)+"} defaultDay="+JSON.stringify(date)+" reload={()=>{}}/>);"},
  bundle:true,write:false,outfile:'pet-multipet-booking-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:"+JSON.stringify(manager)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private,no-store'}});
  if(url.pathname===endpoint+'/preview'){expect(req.postDataJSON()).toEqual(p);return answer({tenantId:tenant,...p,workerLabel:'Trainer',roomLabel:'Room',turnaround:15,visits:slots,reviewDigest});}
  if(url.pathname===endpoint&&req.method()==='POST'){writes++;const c=req.postDataJSON();expect(c).toEqual({...p,reviewDigest,confirmed:true,commandId:c.commandId});commandId=c.commandId;return route.abort('failed');}
  if(url.pathname===endpoint+'/receipt'){expect(url.searchParams.get('commandId')).toBe(commandId);return answer({tenantId:tenant,receipt:{...p,receiptId,commandId,reviewDigest,visits:slots.map((x,i)=>({...x,visitId:i?visit2:visit1,currentStatus:'booked',currentDate:date,currentTime:x.startTime,currentVersion:1}))}});}
  return answer({},404);
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('Book several pets in one household',{exact:true}).click();await page.getByLabel('Household',{exact:true}).selectOption(home);await page.getByRole('checkbox',{name:'Moss'}).check();await page.getByRole('checkbox',{name:'Fern'}).check();
 await page.getByLabel('Qualified worker').selectOption(worker);await page.getByLabel('Managed room').selectOption(room);await page.getByLabel('Appointment calendar time zone').fill(p.timeZone);await page.getByRole('button',{name:'Review consecutive pet appointments'}).click();
 const review=page.getByRole('region',{name:'Reviewed household sequence'});await expect(review).toContainText('Fern: 09:45');await expect(review.getByRole('button',{name:'Book all selected pets'})).toBeDisabled();await review.getByRole('checkbox').check();await review.getByRole('button',{name:'Book all selected pets'}).click();
 await expect(page.getByRole('region',{name:'Recorded household booking'})).toContainText('2 bookings');expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
