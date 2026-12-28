import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px worker submits exact time off, independent manager prepares native draft, worker sees actual status',async({page})=>{
 const [tenant,worker,manager,requestId,draftId]=Array.from({length:5},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42679',endpoint='/api/modules/pet-service-manager/industry-operations/worker-absence',date='2030-01-02';
 let role='worker',status='pending',commandId='',writes=0,native='draft',acknowledged=false;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PetWorkerAbsence} from './src/components/industry/PetWorkerAbsence';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetWorkerAbsence tenantId="+JSON.stringify(tenant)+" manager={location.pathname==='/manager'} ready reload={()=>{}} workers={"+JSON.stringify([{id:worker,label:'Synthetic worker'}])+"}/>);"},
  bundle:true,write:false,outfile:'pet-worker-absence-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:location.pathname==='/worker'?"+JSON.stringify(worker)+":"+JSON.stringify(manager)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(['/worker','/manager'].includes(url.pathname))return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,statusCode=200)=>route.fulfill({status:statusCode,json,headers:{'Cache-Control':'private,no-store'}});
  const row=()=>({id:requestId,version:status==='pending'?1:2,commandId,workerId:worker,from:date,through:date,fromTime:null,throughTime:null,status,
    nativeDraftId:role==='manager'&&status==='prepared'?draftId:null,nativeStatus:status==='prepared'?native:null,nativeVersion:status==='prepared'?(native==='draft'?1:2):null,acknowledgedAt:acknowledged?'2030-01-01T12:00:00Z':null,acknowledgedNativeVersion:acknowledged?2:null,canAcknowledge:role==='worker'&&status==='prepared'&&native==='active'&&!acknowledged,canReview:role==='manager'&&status==='pending',canWithdraw:role==='worker'&&status==='pending'});
  if(url.pathname===endpoint&&req.method()==='GET')return answer({tenantId:tenant,canSubmit:role==='worker',today:'2030-01-01',requests:commandId&&(url.searchParams.get('queue')!=='pending'||status==='pending')?[row()]:[],more:false});
  if(url.pathname===endpoint&&req.method()==='POST'){writes++;const p=req.postDataJSON();if(role==='worker'){if(p.action==='acknowledge'){expect(p).toEqual({action:'acknowledge',requestId,expectedVersion:2,nativeVersion:2,confirmed:true});acknowledged=true;}else{expect(p).toEqual({action:'submit',commandId:p.commandId,from:date,through:date,fromTime:null,throughTime:null,confirmed:true});commandId=p.commandId;}}
   else{expect(p).toEqual({action:'prepare',requestId,expectedVersion:1,confirmed:true});status='prepared';}return route.abort('failed');}
  return answer({},404);
 });
 const enter=async(who:string)=>{role=who;await page.goto(origin+'/'+who);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});await page.getByText('Worker time-off requests',{exact:true}).click();await page.getByRole('button',{name:'Open pending time-off requests'}).click();await expect(page.getByRole('button',{name:'Open pending time-off requests'})).toBeEnabled();};
 await page.setViewportSize({width:390,height:844});await enter('worker');
 const form=page.getByRole('form',{name:'Request time off'});await form.getByLabel('First day off').fill(date);await form.getByLabel('Last day off').fill(date);await expect(form.getByRole('button',{name:'Submit exact time-off request'})).toBeDisabled();
 await form.getByLabel('I confirm these local dates and times.').check();await form.getByRole('button',{name:'Submit exact time-off request'}).click();
 await expect(page.getByRole('status')).toContainText('Assignments have not been blocked');expect(writes).toBe(1);
 await enter('manager');await page.getByRole('button',{name:'Prepare native time-off draft'}).click();expect(writes).toBe(1);
 await page.getByRole('button',{name:'Confirm prepare'}).click();await expect(page.getByRole('status')).toContainText('Native draft prepared');expect(writes).toBe(2);
 native='active';await enter('worker');await page.getByRole('button',{name:'Review recent request history'}).click();
 await expect(page.getByText('Native time-off active',{exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Withdraw my pending request'})).toHaveCount(0);
 await page.getByRole('button',{name:'Acknowledge active time off'}).click();await page.getByRole('button',{name:'Confirm acknowledge'}).click();
 await expect(page.getByRole('status')).toContainText('Active time off acknowledged');expect(writes).toBe(3);
 await enter('manager');await page.getByRole('button',{name:'Review recent request history'}).click();await expect(page.getByText(/Worker acknowledged approved time off on/)).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
