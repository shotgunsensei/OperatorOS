import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('Exact ready crew handoff becomes native completion on phone with one write and original readback',async({page,browser})=>{
 const origin='http://127.0.0.1:42681',tenant='11111111-1111-1111-1111-111111111111',manager='22222222-2222-2222-2222-222222222222';
 const projectId='33333333-3333-3333-3333-333333333333',appointmentId='44444444-4444-4444-4444-444444444444',milestoneId='55555555-5555-5555-5555-555555555555';
 const offerId='66666666-6666-6666-6666-666666666666',reviewId='77777777-7777-7777-7777-777777777777';
 const source={offerId,offerSha256:'a'.repeat(64),reviewId,reviewSha256:'b'.repeat(64),workOn:'2027-12-01',reference:'SYNTHETIC-READY-01'};
 const path='/api/modules/permit-warranty/projects/'+projectId+'/crew-dispatch/'+appointmentId+'/completion-finalize';
 let milestoneVersion=2,receipt:any=null;const writes:any[]=[],reads:string[]=[];
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {ConstructionCrewNativeCompletion as Completion} from './src/components/industry/ConstructionCrewNativeCompletion';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");function Demo(){const [version,setVersion]=React.useState(Number(localStorage.getItem('fixtureVersion')));return <><p>Native milestone version: {version}</p><Completion key={version} tenantId="+JSON.stringify(tenant)+" projectId="+JSON.stringify(projectId)+" appointmentId="+JSON.stringify(appointmentId)+" appointmentVersion={2} milestoneId="+JSON.stringify(milestoneId)+" milestoneVersion={version} disabled={false} onCompleted={()=>setVersion(version+1)}/></>};createRoot(document.getElementById('root')).render(<Demo/>);"},
  bundle:true,write:false,outfile:'permit-crew-native-completion-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const user={id:"+JSON.stringify(manager)+"};const state={user,captureIdentity:()=>()=>true};export function useAuth(){return state};"}));
  }}]});
 const ctx=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'}),phone=await ctx.newPage();
 const setup=async(target:typeof page)=>target.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),method=req.method(),answer=(json:any,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private, no-store'}});
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  const view=()=>({tenantId:tenant,projectId,appointmentId,milestoneId,appointmentVersion:2,milestoneVersion,canFinalize:!receipt,source:receipt?null:source,receipt});
  if(url.pathname===path&&method==='GET')return answer(view());
  if(url.pathname===path&&method==='POST'){
   const c=req.postDataJSON();expect(c.confirmed).toBe(true);expect(c.expectedVersion).toBe(2);expect(c.expectedMilestoneVersion).toBe(2);
   expect(c.offerId).toBe(offerId);expect(c.offerSha256).toBe(source.offerSha256);expect(c.reviewId).toBe(reviewId);expect(c.reviewSha256).toBe(source.reviewSha256);
   expect(c.completionNote).toBe('Synthetic completed electrical work.');expect(c.workOn).toBeUndefined();expect(c.reference).toBeUndefined();
   writes.push(c);milestoneVersion++;
   receipt={id:crypto.randomUUID(),projectId,appointmentId,milestoneId,appointmentVersion:2,milestoneVersion:2,completedMilestoneVersion:3,
    offerId,offerSha256:source.offerSha256,reviewId,reviewSha256:source.reviewSha256,requestId:c.requestId,recordedAt:'2027-12-01T12:00:00.000Z',nativeStatus:'complete'};
   return route.abort('failed');
  }
  if(url.pathname.startsWith(path+'/receipt/')&&method==='GET'){const id=url.pathname.split('/').at(-1)!;reads.push(id);expect(id).toBe(receipt.requestId);return answer(view());}
  return answer({},404);
 });
 try{
  await setup(page);await setup(phone);await page.setViewportSize({width:1280,height:900});const js=bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
  const open=async(target:typeof page)=>{await target.goto(origin);await target.evaluate(v=>localStorage.setItem('fixtureVersion',String(v)),milestoneVersion);await target.addScriptTag({content:js});};
  const desk=(target:typeof page)=>target.getByRole('region',{name:'Finalize exact reviewed crew milestone'}),load=(target:typeof page)=>desk(target).getByRole('button',{name:'Load exact reviewed completion'}).click();
  await open(phone);await load(phone);
  await expect(desk(phone)).toContainText('Evidence reference: SYNTHETIC-READY-01');
  await desk(phone).getByLabel(/Completed work/).fill('Synthetic completed electrical work.');
  await desk(phone).getByRole('button',{name:'Review native milestone completion'}).click();
  await expect(desk(phone).getByRole('button',{name:'Record exact native completion'})).toBeDisabled();
  await desk(phone).getByRole('checkbox').check();await desk(phone).getByRole('button',{name:'Record exact native completion'}).click();
  await expect(phone.getByText('Native milestone version: 3')).toBeVisible();await load(phone);
  await expect(desk(phone)).toContainText('Verified native completion receipt');expect(writes).toHaveLength(1);expect(reads).toEqual([writes[0].requestId]);
  expect(await phone.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await open(page);await load(page);await expect(desk(page)).toContainText('Verified native completion receipt');await expect(desk(page).getByRole('button',{name:'Record exact native completion'})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
 }finally{await ctx.close();}
});
