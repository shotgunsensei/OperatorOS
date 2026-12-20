import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));

for(const mode of ['assign','resolve-exact','resolve-readback','resolve-stale'] as const){
test('390px Permit manager checks exact deadline coordination: '+mode,async({page})=>{
 const palette=readFileSync(resolve(web,'src/components/SaasLayout.tsx'),'utf8').match(/const colors = \{[\s\S]*?\n\};/)?.[0];
 if(!palette)throw new Error('Missing the canonical palette');
 const bundle=await build({stdin:{contents:`
  import {createRoot} from 'react-dom/client';
  import {ConstructionDeadlineCollisions} from './src/components/industry/ConstructionDeadlineCollisions';
  createRoot(document.querySelector('main')).render(<ConstructionDeadlineCollisions tenantId="lab-org" canWrite open={()=>{}}/>);
 `,loader:'tsx',resolveDir:web},bundle:true,write:false,platform:'browser',format:'iife',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"'},
 alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
 plugins:[{name:'isolated-permit-deadline',setup(p){
  p.onResolve({filter:/(?:^|[\\/])components[\\/]SaasLayout(?:\.tsx)?$/},()=>({path:'palette',namespace:'permit-fixture'}));
  p.onResolve({filter:/^@\/lib\/auth$/},()=>({path:'auth',namespace:'permit-fixture'}));
  p.onLoad({filter:/.*/,namespace:'permit-fixture'},args=>({loader:'js',contents:args.path==='palette'?'export '+palette:
   "export const getActiveTenantId=()=> 'lab-org';"}));
 }}]});
 const origin='http://127.0.0.1:42019',api='/api/modules/permit-warranty/deadline-collisions',due='2027-06-10';
 const instruction='Confirm the replacement sign fits.';
 const sha256='a'.repeat(64);
 const deadlines=[
  {id:'exit-sign',kind:'inspection_correction',projectId:'north',jobTitle:'North',title:'Exit sign',status:'assigned',version:4,sourceReference:null},
  {id:'warranty-door',kind:'warranty',projectId:'south',jobTitle:'South',title:'Door',status:'reported',version:1,sourceReference:null},
 ];
 const review={id:'review-1',decision:'triage_plan_recorded',note:'Internal coordination.',reviewedAt:'2027-06-09T11:00:00Z',deadlines};
 const task={id:'saved-task',version:1,current:true,status:'assigned',due,projectId:'north',correctionId:'exit-sign',
  correctionVersion:4,instruction,workerNote:null,managerNote:null};
 const prior={...task,version:2,status:'returned',workerNote:'Sign dimensions checked.'};
 const disposition='Reviewed the worker measurements.';
 const resolved={...prior,version:3,status:'resolved',managerNote:disposition};
 const attempts:Record<string,unknown>[]=[];
 let reads=0;
 await page.clock.setFixedTime(new Date(2027,5,9,12));
 await page.setViewportSize({width:390,height:844});
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><main></main>'});
  expect(req.headers()['x-tenant-id']).toBe('lab-org');
  if(url.pathname===api&&req.method()==='GET'){
   reads++;
   return route.fulfill({json:{asOf:'2027-06-09',through:'2027-06-16',groups:[{due,sha256,jobCount:2,deadlines,current:review,
    history:[review],followThrough:mode==='assign'?(attempts.length===2?[task]:[]):
      (reads===1?[prior]:mode==='resolve-stale'?[{...resolved,current:false}]:[resolved])}],historical:[]}});
  }
  if(url.pathname===api+'/'+due+'/follow-through'&&req.method()==='POST'){
   const body=req.postDataJSON();attempts.push(body);
   const receipt={requestId:body.requestId,reviewId:review.id,sourceSha256:sha256,replayed:attempts.length===2};
   return route.fulfill({status:attempts.length===1?201:200,json:{...receipt,task:attempts.length===1?{...task,correctionId:'other'}:task}});
  }
  if(url.pathname===api+'/follow-through/'+task.id&&req.method()==='PATCH'){
   attempts.push(req.postDataJSON());
   return route.fulfill({json:{task:mode==='resolve-exact'?resolved:{...resolved,workerNote:'Unrelated response.'}}});
  }
  return route.abort();
 });
 await page.goto(origin);
 await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Inspection and warranty deadlines on the same date',{exact:true}).click();
 if(mode!=='assign'){
  const field=page.getByLabel('Manager disposition');
  const submit=page.getByRole('button',{name:'Resolve reviewed coordination'});
  await field.fill(disposition);
  await submit.click();
  if(mode==='resolve-stale'){
   await expect(page.getByRole('alert')).toContainText('No exact resolution could be confirmed');
   await expect(page.getByRole('status')).toHaveCount(0);
   await expect(field).toHaveValue(disposition);
   await expect(submit).toBeDisabled();
  }else{
   await expect(page.getByRole('status')).toContainText('Coordination follow-through resolved');
   await expect(field).toHaveCount(0);
   await expect(page.getByText('Manager disposition: '+disposition,{exact:true})).toBeVisible();
  }
  expect(reads).toBe(mode==='resolve-exact'?1:2);
  expect(attempts).toEqual([{action:'resolve',expectedVersion:2,note:disposition}]);
  return;
 }
 await page.getByText('Assign correction follow-through',{exact:true}).click();
 await page.getByLabel('Exact correction').selectOption('exit-sign');
 await page.getByLabel('Follow-through instruction').fill(instruction);
 const submit=page.getByRole('button',{name:'Assign internal follow-through'});
 await submit.click();
 await expect(page.getByRole('alert')).toContainText('did not match this review and correction');
 await expect(page.getByRole('status')).toHaveCount(0);
 await expect(page.getByLabel('Follow-through instruction')).toHaveValue(instruction);
 expect(reads).toBe(1);
 await submit.click();
 await expect(page.getByRole('status')).toContainText('Internal follow-through recorded for this exact correction');
 await expect(submit).toHaveCount(0);
 expect(attempts).toHaveLength(2);
 expect(attempts[1]).toEqual(attempts[0]);
 expect(attempts[0]).toMatchObject({reviewId:review.id,expectedSha256:sha256,correctionId:'exit-sign',
  expectedCorrectionVersion:4,instruction,requestId:expect.any(String)});
});
}
