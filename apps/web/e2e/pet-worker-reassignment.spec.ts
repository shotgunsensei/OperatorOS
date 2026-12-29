import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
for(const compare of [false,true])test('390px manager '+(compare?'compares two workers before exact reassignment':'reviews same-day staff coverage, confirms exact appointments, recovers lost response'),async({page})=>{
 const [tenant,actor,source,replacement,first,second,receiptId,alternative]=Array.from({length:8},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42699',endpoint='/api/modules/pet-service-manager/industry-operations/day-move',date='2027-01-04',timeZone='America/New_York';
 const records=[{id:source,tenantId:tenant,version:1,kind:'worker_qualification',status:'qualified',title:'Original trainer',data:{workerId:'source-worker'}},{id:replacement,tenantId:tenant,version:1,kind:'worker_qualification',status:'qualified',title:'Replacement worker',data:{workerId:'replacement-worker'}},{id:alternative,tenantId:tenant,version:1,kind:'worker_qualification',status:'qualified',title:'Alternative trainer',data:{workerId:'alternative-worker'}}];
 const p={from:date,to:date,timeZone,sourceQualificationId:source,replacementQualificationId:compare?alternative:replacement,replacementQualificationVersion:1};
 const pins=[{visitId:first,visitVersion:1,reviewDigest:'a'.repeat(64)},{visitId:second,visitVersion:1,reviewDigest:'b'.repeat(64)}];
 const entries=pins.map((v,i)=>({...v,pet:i?'Fern':'Moss',worker:'Original trainer',replacementWorker:compare?'Alternative trainer':'Replacement worker',originalQualificationId:source,replacementQualificationId:p.replacementQualificationId,sourceDate:date,targetDate:date,startTime:i?'10:00':'09:00',duration:30,room:'Managed room'}));
 let writes=0,reads=0,commandId='';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PetWorkerReassignment} from './src/components/industry/PetWorkerReassignment';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetWorkerReassignment tenantId="+JSON.stringify(tenant)+" ready defaultDay="+JSON.stringify(date)+" records={"+JSON.stringify(records)+"} reload={()=>{}}/>);"},
 bundle:true,write:false,outfile:'pet-reassign-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
 plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:"+JSON.stringify(actor)+"},captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
 if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
 const answer=(json:unknown)=>route.fulfill({json,headers:{'Cache-Control':'private, no-store'}});
 if(url.pathname===endpoint&&req.method()==='GET'){reads++;if(compare&&reads===1){const primary={...p,replacementQualificationId:replacement};expect(Object.fromEntries(url.searchParams)).toEqual({...primary,replacementQualificationVersion:'1'});return answer({tenantId:tenant,...primary,entries:[{...entries[0],reviewDigest:'c'.repeat(64),replacementQualificationId:replacement,replacementWorker:'Replacement worker'}],excluded:2});}expect(Object.fromEntries(url.searchParams)).toEqual({...p,replacementQualificationVersion:'1'});return answer({tenantId:tenant,...p,entries,excluded:1});}
 if(url.pathname===endpoint&&req.method()==='POST'){writes++;const input=req.postDataJSON();commandId=input.commandId;expect(input).toEqual({...p,commandId,selected:pins,confirmed:true});return route.abort('failed');}
 if(url.pathname===endpoint+'/receipt'){expect(url.searchParams.get('commandId')).toBe(commandId);return answer({tenantId:tenant,receipt:{...p,commandId,receiptId,entries:pins.map((v,i)=>({...v,date,startTime:entries[i].startTime,currentStartTime:entries[i].startTime,originalQualificationId:source,replacementQualificationId:p.replacementQualificationId,movedVersion:2,currentVersion:2,currentStatus:'booked'}))}});}
 return route.abort();});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Replace worker for selected appointments',{exact:true}).click();await page.getByLabel('Appointment calendar IANA time zone').fill(timeZone);
 await page.getByLabel('Original worker qualification').selectOption(source);await page.getByLabel('Replacement worker qualification').selectOption(replacement+':1');
 if(compare)await page.getByLabel('Optional second replacement to compare').selectOption(alternative+':1');
 await page.getByRole('button',{name:'Review replacement coverage'}).click();
 if(compare){const comparison=page.getByRole('region',{name:'Compare replacement workers'});await expect(comparison.getByText('1 available; 2 excluded')).toBeVisible();await expect(comparison.getByText('2 available; 1 excluded')).toBeVisible();await expect(page.getByRole('button',{name:'Reassign selected appointments'})).toHaveCount(0);await comparison.getByRole('button',{name:'Choose Alternative trainer for reassignment'}).click();expect(reads).toBe(2);}
 await page.getByLabel(/09:00.*Moss/).check();await page.getByLabel(/10:00.*Fern/).check();
 await expect(page.getByRole('button',{name:'Reassign selected appointments'})).toBeDisabled();
 await page.getByLabel(/Confirm exact selected reassignment/).check();await page.getByRole('button',{name:'Reassign selected appointments'}).click();
 await expect(page.getByRole('status')).toContainText('2 appointments reassigned');expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
