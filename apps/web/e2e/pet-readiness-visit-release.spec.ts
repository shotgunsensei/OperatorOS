import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px manager explicitly cancels selected current standalone safety-blocked appointments and reads exact receipt',async({page})=>{
 const [tenant,manager,first,second,receiptId]=Array.from({length:5},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42686',endpoint='/api/modules/pet-service-manager/industry-operations/readiness-visit-release',date='2027-01-04';
 const pins=[{visitId:first,visitVersion:1,proof:'a'.repeat(64),reviewDigest:'b'.repeat(64)},{visitId:second,visitVersion:1,proof:'c'.repeat(64),reviewDigest:'d'.repeat(64)}];
 const entries=pins.map((p,i)=>({...p,pet:i?'Fern':'Moss',date,time:i?'10:00':'09:00',reason:i?'documents_expired':'hold_unresolved'}));
 let writes=0,commandId='';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PetReadinessVisitRelease} from './src/components/industry/PetReadinessVisitRelease';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetReadinessVisitRelease tenantId="+JSON.stringify(tenant)+" ready defaultDay="+JSON.stringify(date)+" reload={()=>{}}/>);"},
  bundle:true,write:false,outfile:'pet-readiness-release-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:"+JSON.stringify(manager)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private,no-store'}});
  if(url.pathname===endpoint&&req.method()==='GET')return answer({tenantId:tenant,from:date,through:date,entries,otherReview:1,checked:3});
  if(url.pathname===endpoint&&req.method()==='POST'){writes++;const p=req.postDataJSON();expect(p).toEqual({commandId:p.commandId,from:date,through:date,selected:pins,confirmed:true});commandId=p.commandId;return route.abort('failed');}
  if(url.pathname===endpoint+'/receipt'){expect(url.searchParams.get('commandId')).toBe(commandId);return answer({tenantId:tenant,receipt:{receiptId,commandId,from:date,through:date,recordedAt:'2026-12-28T12:00:00Z',entries:entries.map(({pet:_pet,...r})=>({...r,cancelledVersion:2}))}});}
  return answer({},404);
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('Release safety-blocked standalone visits',{exact:true}).click();await page.getByRole('button',{name:'Review exact blocked visits'}).click();
 await expect(page.getByText(/1 require separate review/)).toBeVisible();await expect(page.getByText('Explicit unresolved eligibility hold',{exact:true})).toBeVisible();
 const desk=page.getByRole('group',{name:'Selected safety-blocked visits'});await desk.getByRole('button',{name:'Select first 12 eligible blocked visits'}).click();
 await expect(desk.getByRole('button',{name:'Cancel selected safety-blocked visits'})).toBeDisabled();await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Cancel selected safety-blocked visits'}).click();
 await expect(page.getByRole('region',{name:'Recorded safety release batch'})).toContainText('2 cancelled');await expect(page.getByRole('status')).toContainText('No credits, customer notices, other visits or clearance records changed');expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
