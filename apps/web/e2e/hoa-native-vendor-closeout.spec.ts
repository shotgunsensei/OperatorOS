import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('Exact vendor proof linkage and independent review on desktop and phone survives missing submit response',async({page,browser})=>{
 const origin='http://127.0.0.1:42681',tenant='11111111-1111-1111-1111-111111111111',manager='22222222-2222-2222-2222-222222222222',reviewer='33333333-3333-3333-3333-333333333333';
 const unitId='44444444-4444-4444-4444-444444444444',workId='55555555-5555-5555-5555-555555555555',linkId='66666666-6666-6666-6666-666666666666',jobId='77777777-7777-7777-7777-777777777777';
 const base='/api/modules/hoa-property-management/industry-operations/native-vendor-closeout',path=base+'/'+workId,stamp='2027-01-01T00:00:00.000Z';
 const unit={id:unitId,tenantId:tenant,kind:'unit',title:'Synthetic unit',version:1,status:'active',data:{unitCode:'UNIT-1'},updatedAt:stamp};
 const work={id:workId,tenantId:tenant,kind:'maintenance',title:'Synthetic scheduled repair',version:3,status:'scheduled',data:{unitId,resolution:null as string|null},updatedAt:stamp};
 const evidence={jobId,proofDigest:'a'.repeat(64),acceptedAt:stamp,proof:'Synthetic accepted vendor proof',instructions:'Synthetic latch work'};
 let linkStatus='',linkVersion=0,acceptance:{receiptId:string;recordedAt:string}|null=null;
 const actions:any[]=[],receipts=new Map<string,any>(),reads:string[]=[];
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import Work from './src/components/industry/PropertyNativeVendorCloseout';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");function Demo(){const [work,setWork]=React.useState(JSON.parse(localStorage.getItem('fixtureWork')||'null'));async function refresh(){setWork(await (await fetch('/fixture/current')).json())}return <><h1>Exact native maintenance order</h1><button onClick={()=>void refresh()}>Refresh native order</button><p>Native work: {work.status}</p><p>Native version: {work.version}</p>{work.data.resolution&&<p>Resolution: {work.data.resolution}</p>}<Work unit={"+JSON.stringify(unit)+"} work={work} disabled={false} onChanged={()=>void refresh()}/></>};createRoot(document.getElementById('root')).render(<Demo/>);"},
  bundle:true,write:false,outfile:'hoa-vendor-closeout-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const user={id:location.pathname==='/manager'?"+JSON.stringify(manager)+":"+JSON.stringify(reviewer)+"};const state={user,captureIdentity:()=>()=>true};export function useAuth(){return state};"}));
  }}]});
 const ctx=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'}),phone=await ctx.newPage();
 const setup=async(target:typeof page,independent:boolean)=>target.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),method=req.method(),answer=(json:any,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private, no-store'}});
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/manager'||url.pathname==='/reviewer')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  if(url.pathname==='/fixture/current')return answer(work);
  if(url.pathname===path&&method==='GET')return answer({tenantId:tenant,workId,unitId,unitVersion:1,workVersion:work.version,workStatus:work.status,
   evidence:linkStatus||url.searchParams.get('jobId')===jobId?evidence:null,link:linkStatus?{id:linkId,version:linkVersion,status:linkStatus,jobId,sourceCurrent:true,acceptance,
    canAccept:independent&&linkStatus==='pending',canWithdraw:linkStatus==='pending'}:null});
  if(url.pathname===path&&method==='POST'){
   const c=req.postDataJSON();expect(c.confirmed).toBe(true);expect(c.unitId).toBe(unitId);expect(c.workVersion).toBe(work.version);
   if(c.action==='link'){expect(c.jobId).toBe(jobId);expect(c.proofDigest).toBe(evidence.proofDigest);expect(c.acceptedAt).toBe(stamp);work.data.resolution=c.resolution;work.status='awaiting_acceptance';linkStatus='pending';}
   else{expect(independent).toBe(true);expect(c.linkId).toBe(linkId);expect(c.linkVersion).toBe(linkVersion);expect(c.jobId).toBeUndefined();work.status='accepted';linkStatus='accepted';}
   actions.push(c);linkVersion++;work.version++;
   receipts.set(c.requestId,{id:crypto.randomUUID(),workId,unitId,unitVersion:1,workVersion:c.workVersion,requestId:c.requestId,jobId,linkId,linkVersion,action:c.action,
    proofDigest:evidence.proofDigest,acceptedAt:stamp,nativeWorkVersion:work.version,nativeStatus:work.status,recordedAt:stamp});
   if(c.action==='accept')acceptance={receiptId:receipts.get(c.requestId).id,recordedAt:stamp};return route.abort('failed');
  }
  if(url.pathname.startsWith(path+'/receipt/')&&method==='GET'){const id=url.pathname.split('/').at(-1)!;reads.push(id);return answer({receipt:receipts.get(id)});}
  return answer({},404);
 });
 try{
  await setup(page,false);await setup(phone,true);await page.setViewportSize({width:1280,height:900});
  const js=bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
  const open=async(target:typeof page,role:string)=>{await target.goto(origin+'/'+role);await target.evaluate(w=>localStorage.setItem('fixtureWork',JSON.stringify(w)),work);await target.addScriptTag({content:js});};
  const desk=(target:typeof page)=>target.getByRole('region',{name:'Link accepted vendor proof'});
  const load=(target:typeof page)=>desk(target).getByRole('button',{name:'Load exact vendor closeout'}).click();
  const confirm=async(target:typeof page,label:string)=>{const d=desk(target);await d.getByRole('button',{name:label,exact:true}).click();await expect(d.getByRole('button',{name:'Confirm exact vendor closeout action'})).toBeDisabled();await d.getByRole('checkbox').check();await d.getByRole('button',{name:'Confirm exact vendor closeout action'}).click();};
  await open(page,'manager');await load(page);
  await desk(page).getByLabel('Accepted vendor job reference').fill(jobId);
  await desk(page).getByRole('button',{name:'Verify accepted vendor proof'}).click();
  await expect(desk(page)).toContainText('Synthetic accepted vendor proof');
  await desk(page).getByLabel('Native operational resolution').fill('Synthetic exact latch repair completed');
  await confirm(page,'Link exact evidence and submit native resolution');
  await expect(page.getByText('Native work: awaiting_acceptance')).toBeVisible();
  await load(page);await expect(desk(page).getByRole('button',{name:'Independently accept linked native work'})).toHaveCount(0);
  await open(phone,'reviewer');await load(phone);await expect(desk(phone)).toContainText('Vendor evidence linked; independent native acceptance pending');
  await confirm(phone,'Independently accept linked native work');
  await expect(phone.getByText('Native work: accepted')).toBeVisible();await load(phone);
  await expect(desk(phone)).toContainText('Linked native work accepted');await expect(desk(phone)).toContainText('Verified native acceptance receipt:');
  expect(actions.map(a=>a.action)).toEqual(['link','accept']);expect(reads).toEqual(actions.map(a=>a.requestId));
  expect(await phone.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
 }finally{await ctx.close();}
});
