import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px worker records measured completed plan outcome and independent manager reviews native evidence',async({page})=>{
 const [tenant,worker,manager,visitId,planId,resultId,reviewId,correctionId,finalReviewId]=Array.from({length:9},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42682',endpoint='/api/modules/pet-service-manager/industry-operations/training-followup/outcome',date='2026-12-28',sourceDigest='a'.repeat(64),recordedAt='2026-12-28T13:00:00.000Z';
 let role='worker',state='awaiting_worker',writes=0,corrected=false,rereviewed=false;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PetTrainingOutcome} from './src/components/industry/PetTrainingOutcome';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetTrainingOutcome tenantId="+JSON.stringify(tenant)+" visitId="+JSON.stringify(visitId)+" visitVersion={3} date="+JSON.stringify(date)+" ready/>);"},
  bundle:true,write:false,outfile:'pet-training-outcome-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:location.pathname==='/worker'?"+JSON.stringify(worker)+":"+JSON.stringify(manager)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 const key={visitId,visitVersion:3,planId,sourceDigest};
 const view=()=>({tenantId:tenant,...key,date,state,goalLabel:'Door recall',target:80,minimum:5,planAction:'repeat_goal',previousSuccesses:4,previousAttempts:5,
  measurement:{successes:3,attempts:6},result:state==='awaiting_worker'?null:{id:resultId,outcome:'measured_planned_goal',recordedAt},review:state==='reviewed'?{id:reviewId,decision:'followup_required',recordedAt}:null,
  canRecord:role==='worker'&&state==='awaiting_worker',canReview:role==='manager'&&state==='awaiting_manager',
  correction:corrected?{id:correctionId,correctedOutcome:'measured_planned_goal',reason:'practice_adjustment_needed',nextAction:'adapt_practice',recordedAt}:null,
  finalReview:rereviewed?{id:finalReviewId,decision:'record_reviewed',recordedAt}:null,
  canCorrect:role==='worker'&&state==='reviewed'&&!corrected,canRereview:role==='manager'&&corrected&&!rereviewed});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(['/worker','/manager'].includes(url.pathname))return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private,no-store'}});
  if(url.pathname===endpoint&&req.method()==='GET')return answer(view());
  if(url.pathname===endpoint&&req.method()==='POST'){writes++;const p=req.postDataJSON();
   if(role==='worker'){if(p.action==='record'){expect(p).toEqual({...key,action:'record',outcome:'measured_planned_goal',confirmed:true});state='awaiting_manager';}
    else{expect(p).toEqual({...key,action:'correct',resultId,reviewId,correctedOutcome:'measured_planned_goal',reason:'practice_adjustment_needed',nextAction:'adapt_practice',confirmed:true});corrected=true;}}
   else{if(p.action==='review'){expect(p).toEqual({...key,action:'review',resultId,decision:'followup_required',confirmed:true});state='reviewed';}
    else{expect(p).toEqual({...key,action:'rereview',resultId,reviewId,correctionId,decision:'record_reviewed',confirmed:true});rereviewed=true;}}
   return route.abort('failed');}
  return answer({},404);
 });
 const enter=async(who:string)=>{role=who;await page.goto(origin+'/'+who);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});await page.getByText('Completed training plan outcome',{exact:true}).click();await page.getByRole('button',{name:'Review planned versus observed training'}).click();};
 await page.setViewportSize({width:390,height:844});await enter('worker');
 await expect(page.getByText('Exact matching native measurement: 3/6')).toBeVisible();await expect(page.getByRole('button',{name:'Record completed plan outcome'})).toBeDisabled();
 await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Record completed plan outcome'}).click();await expect(page.getByRole('status')).toContainText('independent manager review required');expect(writes).toBe(1);
 await enter('manager');await page.getByLabel('Independent review decision').selectOption('followup_required');await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Save independent training review'}).click();
 await expect(page.getByRole('status')).toContainText('Independent review recorded');expect(writes).toBe(2);
 await enter('worker');await expect(page.getByText('Manager decision: Follow-up session review required')).toBeVisible();
 await page.getByLabel('Reason for clarification or correction').selectOption('practice_adjustment_needed');await page.getByLabel('Recommended next coaching action').selectOption('adapt_practice');
 await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Submit exact training correction'}).click();
 await expect(page.getByRole('status')).toContainText('independent re-review required');expect(writes).toBe(3);
 await enter('manager');await page.getByLabel('Correction review decision').selectOption('record_reviewed');await page.getByRole('checkbox').check();
 await page.getByRole('button',{name:'Save independent correction review'}).click();await expect(page.getByRole('status')).toContainText('original evidence kept');expect(writes).toBe(4);
 await enter('worker');await expect(page.getByText('Independent correction review: Evidence reviewed; retain result')).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
