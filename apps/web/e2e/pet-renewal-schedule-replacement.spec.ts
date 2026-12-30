import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px manager preserves paused unissued renewal and corrects exact dates without issuing credits',async({page})=>{
 const [tenant,manager,packageId,renewalId,newRenewalId,receiptId]=Array.from({length:6},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42697',endpoint='/api/modules/pet-service-manager/industry-operations/renewal-schedule-replacement';
 const pack={id:packageId,tenantId:tenant,version:1,title:'Six visits',kind:'visit_package',status:'issued',data:{credits:6}},row={id:renewalId,tenantId:tenant,version:2,title:'Next cycle',kind:'package_renewal',status:'paused',data:{packageId,successorLabel:'Next six',credits:6,validFrom:'2027-03-01',validThrough:'2027-03-31'}};
 const p={packageId,packageVersion:1,renewalId,renewalVersion:2,validFrom:'2027-03-05',validThrough:'2027-04-04',reason:'date_entry_correction'},reviewDigest='a'.repeat(64);
 const view={tenantId:tenant,...p,oldStatus:'paused',oldFrom:row.data.validFrom,oldThrough:row.data.validThrough,packageLabel:pack.title,petLabel:'Moss',credits:6,successorLabel:'Next six',remaining:5,reserved:1,consumed:0,reviewDigest};
 let writes=0,commandId='';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PetRenewalScheduleReplacement} from './src/components/industry/PetRenewalScheduleReplacement';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetRenewalScheduleReplacement pack={"+JSON.stringify(pack)+"} row={"+JSON.stringify(row)+"} ready reload={()=>{}}/>);"},
  bundle:true,write:false,outfile:'pet-renewal-schedule-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:"+JSON.stringify(manager)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private,no-store'}});
  if(url.pathname===endpoint+'/preview'){expect(req.postDataJSON()).toEqual(p);return answer(view);}
  if(url.pathname===endpoint&&req.method()==='POST'){writes++;const c=req.postDataJSON();expect(c).toEqual({...p,reviewDigest,commandId:c.commandId,confirmed:true});commandId=c.commandId;return route.abort('failed');}
  if(url.pathname===endpoint+'/receipt'){expect(url.searchParams.get('commandId')).toBe(commandId);return answer({tenantId:tenant,receipt:{...p,reviewDigest,commandId,receiptId,newRenewalId,oldStatus:'paused',oldFrom:row.data.validFrom,oldThrough:row.data.validThrough,credits:6,newVersion:2,currentReplacementStatus:'paused',currentReplacementVersion:2}});}
  return answer({},404);
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('Correct unissued renewal schedule',{exact:true}).click();await page.getByLabel('Corrected renewal start').fill(p.validFrom);await page.getByLabel('Corrected renewal end').fill(p.validThrough);await page.getByRole('button',{name:'Review corrected renewal dates'}).click();
 const review=page.getByRole('region',{name:'Reviewed renewal schedule correction'});await expect(review).toContainText('6 proposed credits unchanged');await expect(review.getByRole('button',{name:'Replace unissued renewal schedule'})).toBeDisabled();await review.getByRole('checkbox').check();await review.getByRole('button',{name:'Replace unissued renewal schedule'}).click();
 await expect(page.getByRole('region',{name:'Recorded renewal schedule replacement'})).toContainText('current paused');await expect(page.getByRole('status')).toContainText('No credits issued or moved');expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
