import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px manager confirms exact destination appointments and recovers same native day move receipt',async({page})=>{
 const [tenant,manager,first,second,receiptId]=Array.from({length:5},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42687',endpoint='/api/modules/pet-service-manager/industry-operations/day-move',from='2027-01-04',to='2027-01-06',timeZone='America/New_York';
 const pins=[{visitId:first,visitVersion:1,reviewDigest:'a'.repeat(64)},{visitId:second,visitVersion:1,reviewDigest:'b'.repeat(64)}];
 const entries=pins.map((p,i)=>({...p,pet:i?'Fern':'Moss',worker:'Assigned trainer',room:'Managed room',sourceDate:from,targetDate:to,startTime:i?'10:00':'09:00',duration:30,turnaround:15,sourceUtc:from+(i?'T15:00:00Z':'T14:00:00Z'),targetUtc:to+(i?'T15:00:00Z':'T14:00:00Z')}));
 let writes=0,commandId='';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PetDayMove} from './src/components/industry/PetDayMove';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetDayMove tenantId="+JSON.stringify(tenant)+" ready defaultDay="+JSON.stringify(from)+" reload={()=>{}}/>);"},
  bundle:true,write:false,outfile:'pet-day-move-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:"+JSON.stringify(manager)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private,no-store'}});
  if(url.pathname===endpoint&&req.method()==='GET'){expect(url.searchParams.get('from')).toBe(from);expect(url.searchParams.get('to')).toBe(to);expect(url.searchParams.get('timeZone')).toBe(timeZone);return answer({tenantId:tenant,from,to,timeZone,entries,excluded:1});}
  if(url.pathname===endpoint&&req.method()==='POST'){writes++;const p=req.postDataJSON();expect(p).toEqual({commandId:p.commandId,from,to,timeZone,selected:pins,confirmed:true});commandId=p.commandId;return route.abort('failed');}
  if(url.pathname===endpoint+'/receipt'){expect(url.searchParams.get('commandId')).toBe(commandId);return answer({tenantId:tenant,receipt:{receiptId,commandId,from,to,timeZone,recordedAt:'2026-12-28T12:00:00Z',entries:pins.map((p,i)=>({...p,date:to,startTime:entries[i].startTime,duration:30,movedVersion:2,currentDate:to,currentStatus:'booked',currentVersion:2}))}});}
  return answer({},404);
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('Move selected standalone appointments to another day',{exact:true}).click();await page.getByLabel('Destination service date').fill(to);await page.getByLabel('Appointment calendar IANA time zone').fill(timeZone);
 await page.getByRole('button',{name:'Review destination slots'}).click();await expect(page.getByText(/2 individually checked destination slots/)).toBeVisible();
 const desk=page.getByRole('group',{name:'Selected appointment day moves'});await desk.getByRole('button',{name:'Select first 12 eligible appointments'}).click();
 await expect(desk.getByRole('button',{name:'Move selected appointments'})).toBeDisabled();await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Move selected appointments'}).click();
 await expect(page.getByRole('region',{name:'Recorded appointment day move'})).toContainText('2 moved');await expect(page.getByRole('status')).toContainText('Same local times, assigned workers and rooms');expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px manager confirms same-day adjusted appointment times and recovers exact native time move receipt',async({page})=>{
 const [tenant,manager,first,second,receiptId]=Array.from({length:5},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42689',endpoint='/api/modules/pet-service-manager/industry-operations/day-move',from='2027-01-04',to='2027-01-04',timeZone='America/New_York',minutes=60;
 const pins=[{visitId:first,visitVersion:1,reviewDigest:'a'.repeat(64)},{visitId:second,visitVersion:1,reviewDigest:'b'.repeat(64)}];
 const entries=pins.map((p,i)=>({...p,pet:i?'Fern':'Moss',worker:'Assigned trainer',room:'Managed room',sourceDate:from,targetDate:to,startTime:i?'13:00':'09:00',targetStartTime:i?'14:00':'10:00',duration:30,turnaround:15,sourceUtc:from+(i?'T18:00:00Z':'T14:00:00Z'),targetUtc:to+(i?'T19:00:00Z':'T15:00:00Z')}));
 let writes=0,commandId='';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PetDayMove} from './src/components/industry/PetDayMove';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetDayMove tenantId="+JSON.stringify(tenant)+" ready defaultDay="+JSON.stringify(from)+" reload={()=>{}}/>);"},
  bundle:true,write:false,outfile:'pet-day-move-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:"+JSON.stringify(manager)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private,no-store'}});
  if(url.pathname===endpoint&&req.method()==='GET'){expect(url.searchParams.get('from')).toBe(from);expect(url.searchParams.get('to')).toBe(to);expect(url.searchParams.get('timeZone')).toBe(timeZone);expect(url.searchParams.get('minutes')).toBe(String(minutes));return answer({tenantId:tenant,from,to,timeZone,minutes,entries,excluded:1});}
  if(url.pathname===endpoint&&req.method()==='POST'){writes++;const p=req.postDataJSON();expect(p).toEqual({commandId:p.commandId,from,to,timeZone,minutes,selected:pins,confirmed:true});commandId=p.commandId;return route.abort('failed');}
  if(url.pathname===endpoint+'/receipt'){expect(url.searchParams.get('commandId')).toBe(commandId);return answer({tenantId:tenant,receipt:{receiptId,commandId,from,to,timeZone,minutes,recordedAt:'2026-12-28T12:00:00Z',entries:pins.map((p,i)=>({...p,date:to,startTime:entries[i].targetStartTime,originalStartTime:entries[i].startTime,duration:30,movedVersion:2,currentDate:to,currentStatus:'booked',currentVersion:2}))}});}
  return answer({},404);
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('Move selected standalone appointments to another day',{exact:true}).click();await page.getByLabel('Destination service date').fill(to);await page.getByLabel('Optional start-time adjustment in minutes (negative is earlier)').fill('60');await page.getByLabel('Appointment calendar IANA time zone').fill(timeZone);
 await page.getByRole('button',{name:'Review destination slots'}).click();await expect(page.getByText(/2 individually checked destination slots/)).toBeVisible();
 const desk=page.getByRole('group',{name:'Selected appointment day moves'});await desk.getByRole('button',{name:'Select first 12 eligible appointments'}).click();
 await expect(desk.getByRole('button',{name:'Move selected appointments'})).toBeDisabled();await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Move selected appointments'}).click();
 await expect(page.getByRole('region',{name:'Recorded appointment day move'})).toContainText('2 moved');await expect(page.getByRole('status')).toContainText('Adjusted by 60 minutes');expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px manager confirms exact package appointment day move preserves reserved package balance',async({page})=>{
 const [tenant,manager,first,second,receiptId,packageId]=Array.from({length:6},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42698',endpoint='/api/modules/pet-service-manager/industry-operations/day-move',from='2027-01-04',to='2027-01-06',timeZone='America/New_York',packageVersion=1;
 const pack={id:packageId,tenantId:tenant,version:packageVersion,status:'issued',title:'Six visits',kind:'visit_package',data:{serviceType:'walking',validThrough:'2027-02-01'}},packageBalance={issued:6,unallocated:4,reserved:2,consumed:0,released:0};
 const pins=[{visitId:first,visitVersion:1,reviewDigest:'a'.repeat(64)},{visitId:second,visitVersion:1,reviewDigest:'b'.repeat(64)}];
 const entries=pins.map((p,i)=>({...p,pet:i?'Fern':'Moss',worker:'Assigned trainer',room:'Managed room',sourceDate:from,targetDate:to,startTime:i?'10:00':'09:00',duration:30,turnaround:15,sourceUtc:from+(i?'T15:00:00Z':'T14:00:00Z'),targetUtc:to+(i?'T15:00:00Z':'T14:00:00Z')}));
 let writes=0,commandId='';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PetDayMove} from './src/components/industry/PetDayMove';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetDayMove tenantId="+JSON.stringify(tenant)+" ready defaultDay="+JSON.stringify(from)+" packages={"+JSON.stringify([pack])+"} reload={()=>{}}/>);"},
  bundle:true,write:false,outfile:'pet-day-move-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:"+JSON.stringify(manager)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private,no-store'}});
  if(url.pathname===endpoint&&req.method()==='GET'){expect(url.searchParams.get('from')).toBe(from);expect(url.searchParams.get('to')).toBe(to);expect(url.searchParams.get('timeZone')).toBe(timeZone);expect(url.searchParams.get('packageId')).toBe(packageId);expect(url.searchParams.get('packageVersion')).toBe('1');return answer({tenantId:tenant,from,to,timeZone,packageId,packageVersion,packageBalance,entries,excluded:1});}
  if(url.pathname===endpoint&&req.method()==='POST'){writes++;const p=req.postDataJSON();expect(p).toEqual({commandId:p.commandId,from,to,timeZone,packageId,packageVersion,selected:pins,confirmed:true});commandId=p.commandId;return route.abort('failed');}
  if(url.pathname===endpoint+'/receipt'){expect(url.searchParams.get('commandId')).toBe(commandId);return answer({tenantId:tenant,receipt:{receiptId,commandId,from,to,timeZone,packageId,packageVersion,packageBalance,recordedAt:'2026-12-28T12:00:00Z',entries:pins.map((p,i)=>({...p,date:to,startTime:entries[i].startTime,duration:30,movedVersion:2,currentDate:to,currentStatus:'booked',currentVersion:2}))}});}
  return answer({},404);
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('Move selected standalone appointments to another day',{exact:true}).click();await page.getByLabel('Appointment entitlement selection').selectOption(packageId+':1');await page.getByLabel('Destination service date').fill(to);await page.getByLabel('Appointment calendar IANA time zone').fill(timeZone);
 await page.getByRole('button',{name:'Review destination slots'}).click();await expect(page.getByText(/2 individually checked destination slots/)).toBeVisible();
 const desk=page.getByRole('group',{name:'Selected appointment day moves'});await desk.getByRole('button',{name:'Select first 12 eligible appointments'}).click();
 await expect(desk.getByRole('button',{name:'Move selected appointments'})).toBeDisabled();await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Move selected appointments'}).click();
 await expect(page.getByRole('region',{name:'Recorded appointment day move'})).toContainText('2 moved');await expect(page.getByRole('region',{name:'Recorded appointment day move'})).toContainText('2 reserved, 4 unallocated');await expect(page.getByRole('status')).toContainText('no credits or messages changed');expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
