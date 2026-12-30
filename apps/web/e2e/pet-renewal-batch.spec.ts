import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px manager reviews exact recurring draft balances and pauses selected proposals without issuing credits',async({page})=>{
 const [tenant,manager,pack1,pack2,r1,r2,receiptId]=Array.from({length:7},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42685',endpoint='/api/modules/pet-service-manager/industry-operations/renewal-batch',date='2026-12-28';
 const pins=[{renewalId:r1,renewalVersion:1,packageId:pack1,packageVersion:1,sourceDigest:'a'.repeat(64)},{renewalId:r2,renewalVersion:1,packageId:pack2,packageVersion:1,sourceDigest:'b'.repeat(64)}];
 const entries=pins.map((p,i)=>({...p,packageExpires:date,petLabel:i?'Fern':'Moss',packageLabel:'Existing visits',service:'walking',draftLabel:i?'Four next visits':'Six next visits',proposedCredits:i?4:6,validFrom:'2026-12-29',validThrough:'2027-01-29',
  resumeEligible:false,renewalStatus:'draft',petStatus:'active',householdStatus:'active',verifiedBalance:i?null:{issued:6,unallocated:5,reserved:1,consumed:0,released:0}}));
 let writes=0,commandId='';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PetRenewalBatch} from './src/components/industry/PetRenewalBatch';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetRenewalBatch tenantId="+JSON.stringify(tenant)+" ready defaultDay="+JSON.stringify(date)+" reload={()=>{}}/>);"},
  bundle:true,write:false,outfile:'pet-renewal-batch-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:"+JSON.stringify(manager)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private,no-store'}});
  if(url.pathname===endpoint&&req.method()==='GET')return answer({tenantId:tenant,from:date,through:date,checkedOn:date,entries,excluded:0});
  if(url.pathname===endpoint&&req.method()==='POST'){writes++;const p=req.postDataJSON();expect(p).toEqual({commandId:p.commandId,from:date,through:date,action:'pause',reason:'customer_review_pending',selected:pins,confirmed:true});commandId=p.commandId;return route.abort('failed');}
  if(url.pathname===endpoint+'/receipt'){expect(url.searchParams.get('commandId')).toBe(commandId);return answer({tenantId:tenant,receipt:{receiptId,commandId,from:date,through:date,action:'pause',reason:'customer_review_pending',recordedAt:'2026-12-28T12:00:00Z',entries:pins.map(p=>({...p,oldStatus:'draft',newStatus:'paused',newVersion:2,currentVersion:2,currentStatus:'paused'}))}});}
  return answer({},404);
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('Recurring package renewal action desk',{exact:true}).click();await page.getByRole('button',{name:'Review exact open renewals'}).click();
 await expect(page.getByText(/Verified recorded ledger: 5 unallocated/)).toBeVisible();await expect(page.getByText('Original balance evidence unavailable. Do not infer available credits.')).toBeVisible();
 const desk=page.getByRole('group',{name:'Select native renewal disposition'});await desk.getByLabel('Batch disposition').selectOption('pause');await desk.getByLabel('Reason').selectOption('customer_review_pending');await desk.getByRole('button',{name:'Select first 12 eligible drafts'}).click();
 await expect(desk.getByRole('button',{name:'Apply exact renewal disposition'})).toBeDisabled();await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Apply exact renewal disposition'}).click();
 await expect(page.getByRole('region',{name:'Recorded native renewal batch'})).toContainText('recorded paused; current paused');await expect(page.getByRole('status')).toContainText('No credits were issued or changed');expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
