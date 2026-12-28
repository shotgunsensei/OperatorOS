import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px manager reviews exact impending clearance renewal without a booked visit',async({page})=>{
 const [tenant,manager,petId,homeId,priorReviewId,newReviewId,receiptId]=Array.from({length:7},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42696',endpoint='/api/modules/pet-service-manager/industry-operations/proactive-renewal',date=(n:number)=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
 const record=(id:string,kind:string,title:string,status:string,data:object)=>({tenantId:tenant,id,kind,title,status,data,version:1});
 const records=[record(petId,'pet_profile','Moss','active',{householdId:homeId}),record(homeId,'household','Home','active',{}),record(priorReviewId,'eligibility_review','Prior','recorded',{petId,decision:'cleared',effectiveFrom:date(-10),validThrough:date(2)})];
 const p={petId,petVersion:1,validThrough:date(60),source:'written_record_reviewed'},reviewDigest='a'.repeat(64),view={tenantId:tenant,...p,priorReviewId,priorReviewVersion:1,petLabel:'Moss',previousExpiry:date(2),effectiveFrom:date(3),reviewDate:date(0),reviewDigest};
 let writes=0,commandId='';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PetProactiveRenewal} from './src/components/industry/PetProactiveRenewal';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetProactiveRenewal tenantId="+JSON.stringify(tenant)+" ready records={"+JSON.stringify(records)+"} reload={()=>{}}/>);"},
  bundle:true,write:false,outfile:'pet-proactive-renewal-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:"+JSON.stringify(manager)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private,no-store'}});
  if(url.pathname===endpoint+'/preview'){expect(req.postDataJSON()).toEqual(p);return answer(view);}
  if(url.pathname===endpoint&&req.method()==='POST'){writes++;const c=req.postDataJSON();expect(c).toEqual({...p,reviewDigest,confirmed:true,commandId:c.commandId});commandId=c.commandId;return route.abort('failed');}
  if(url.pathname===endpoint+'/receipt'){expect(url.searchParams.get('commandId')).toBe(commandId);return answer({tenantId:tenant,receipt:{...p,reviewDigest,commandId,receiptId,priorReviewId,priorReviewVersion:1,previousExpiry:date(2),effectiveFrom:date(3),newReviewId,currentState:'renewal_current'}});}
  return answer({},404);
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('Renew eligibility before booking',{exact:true}).click();await page.getByLabel('Pet with clearance due').selectOption(petId);await page.getByLabel('New verified expiry').fill(p.validThrough);await page.getByRole('button',{name:'Review proactive renewal'}).click();
 const review=page.getByRole('region',{name:'Reviewed proactive renewal'});await expect(review).toContainText(date(3));await expect(review.getByRole('button',{name:'Record proactive eligibility renewal'})).toBeDisabled();await review.getByRole('checkbox').check();await review.getByRole('button',{name:'Record proactive eligibility renewal'}).click();
 await expect(page.getByRole('region',{name:'Recorded proactive renewal'})).toContainText(receiptId);expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
