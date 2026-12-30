import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px assigned trainer records a concern, recovers exact response and cannot silently release class',async({page})=>{
 const [tenant,actor,classId,staffingId]=Array.from({length:4},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0')),date='2027-06-10';
 const origin='http://127.0.0.1:42697',path='/api/modules/pet-service-manager/industry-operations/class-staffing/mine';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import {createRoot} from 'react-dom/client';import {PetMyClassAssignments} from './src/components/industry/PetMyClassAssignments';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetMyClassAssignments tenantId={"+JSON.stringify(tenant)+"} defaultDay={"+JSON.stringify(date)+"} ready/>);"},
  bundle:true,write:false,outfile:'pet-my-class-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:"+JSON.stringify(actor)+"},captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 let response:null|{decision:string;recordedAt:string}=null,writes=0;
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  if(url.pathname!==path)return route.abort();
  if(req.method()==='POST'){writes++;expect(req.postDataJSON()).toEqual({classId,classVersion:1,staffingId,decision:'unavailable',confirmed:true});response={decision:'unavailable',recordedAt:'2027-06-09T15:00:00Z'};return route.abort('failed');}
  expect(url.searchParams.get('date')).toBe(date);return route.fulfill({json:{tenantId:tenant,assignments:[{classId,classVersion:1,staffingId,title:'Synthetic class',date,time:'09:00',timeZone:'America/New_York',duration:45,response,responseOpen:true,arrivalWindow:false}]},headers:{'Cache-Control':'private, no-store'}});
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('My assigned classes',{exact:true}).click();await page.getByRole('button',{name:'Load my class assignments'}).click();
 await expect(page.getByText('Synthetic class',{exact:true})).toBeVisible();
 await page.getByLabel('Class coverage response').selectOption('unavailable');await page.getByRole('button',{name:'Record exact class coverage response'}).click();
 await expect(page.getByRole('status')).toContainText('Exact class assignment response recorded');
 await expect(page.getByText('I am unavailable — response recorded')).toBeVisible();expect(writes).toBe(1);
 await expect(page.getByRole('button',{name:'Record exact class coverage response'})).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px assigned trainer records observed class arrival and recovers without changing attendance',async({page})=>{
 const [tenant,actor,classId,staffingId,seatId,arrivalId]=Array.from({length:6},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42698',path='/api/modules/pet-service-manager/industry-operations/class-staffing/check-in';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PetMyClassAssignments} from './src/components/industry/PetMyClassAssignments';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetMyClassAssignments tenantId="+JSON.stringify(tenant)+" defaultDay=\"2027-06-10\" ready/>);"},
 bundle:true,write:false,outfile:'pet-class-arrival-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
 plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:"+JSON.stringify(actor)+"},captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 let arrival:null|{id:string;recordedAt:string}=null,writes=0;
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
 if(url.pathname===path.replace('/check-in','/mine'))return route.fulfill({json:{tenantId:tenant,assignments:[{classId,classVersion:1,staffingId,title:'Current synthetic class',date:'2027-06-10',time:'09:00',timeZone:'America/New_York',duration:45,responseOpen:false,arrivalWindow:true,response:{decision:'acknowledged',recordedAt:'2027-06-10T12:00:00Z'}}]},headers:{'Cache-Control':'private, no-store'}});
 if(url.pathname!==path)return route.abort();if(req.method()==='POST'){writes++;expect(req.postDataJSON()).toEqual({classId,classVersion:1,staffingId,reservationId:seatId,reservationVersion:1,confirmed:true});arrival={id:arrivalId,recordedAt:'2027-06-10T13:00:00Z'};return route.abort('failed');}
 return route.fulfill({json:{tenantId:tenant,classId,classVersion:1,staffingId,withinCheckInWindow:true,trainerAcknowledged:true,entries:[{reservationId:seatId,reservationVersion:1,pet:'Moss',verdict:'checks_passed',arrival,canRecord:!arrival}]},headers:{'Cache-Control':'private, no-store'}});});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('My assigned classes',{exact:true}).click();await page.getByRole('button',{name:'Load my class assignments'}).click();
 await expect(page.getByText('Current synthetic class',{exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Record exact class coverage response'})).toHaveCount(0);
 await page.getByText('Class arrival desk',{exact:true}).click();await page.getByRole('button',{name:'Review current class arrivals'}).click();
 await page.getByLabel('Select this exact arriving pet').check();await expect(page.getByRole('button',{name:'Record exact class arrival'})).toBeDisabled();
 await page.getByLabel(/I personally observed/).check();await page.getByRole('button',{name:'Record exact class arrival'}).click();
 await expect(page.getByRole('status')).toContainText('Exact physical arrival recorded. Seat and attendance remain unchanged.');expect(writes).toBe(1);
 await expect(page.getByRole('button',{name:'Record exact class arrival'})).toHaveCount(0);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
