import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('Fresh Script Ops device reopens only exact original runbook package with GET',async({page,browser})=>{
 const origin='http://127.0.0.1:42681',tenant='11111111-1111-1111-1111-111111111111',user='22222222-2222-2222-2222-222222222222',id='33333333-3333-3333-3333-333333333333';
 const runId='44444444-4444-4444-4444-444444444444',runbookId='55555555-5555-5555-5555-555555555555',evidenceId='66666666-6666-6666-6666-666666666666';
 const edition={id,expectedVersion:1,expectedSha256:'a'.repeat(64)},receipt={runId,runbookId,evidenceId,runbookPath:'/modules/techdeck/runbooks/'+runbookId,evidencePath:'/modules/techdeck/evidence/'+evidenceId};
 const path='/api/modules/ninjamation/scripts/'+id+'/techdeck-package',reads:string[]=[],opened:string[]=[];
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {ScriptOpsRunbookReceipt as Receipt} from './src/components/module-shells/ScriptOpsRunbookReceipt';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')).render(<Receipt edition={"+JSON.stringify(edition)+"}/>);"},
  bundle:true,write:false,outfile:'scriptops-runbook-receipt-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const user={id:"+JSON.stringify(user)+"};const state={user,captureIdentity:()=>()=>true};export function useAuth(){return state};"}));
  }}]});
 const ctx=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'}),phone=await ctx.newPage();
 let bad=false;
 const setup=async(target:typeof page)=>target.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),method=req.method();
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  if(url.pathname===path){expect(method).toBe('GET');expect(req.headers()['x-tenant-id']).toBe(tenant);expect(url.searchParams.get('expectedVersion')).toBe('1');expect(url.searchParams.get('expectedSha256')).toBe(edition.expectedSha256);reads.push(method);
   return route.fulfill({json:{tenantId:tenant,scriptId:id,expectedVersion:1,expectedSha256:edition.expectedSha256,receipt:bad?{...receipt,runbookPath:'/modules/techdeck/runbooks/unrelated'}:receipt},headers:{'Cache-Control':'private, no-store'}});}
  if(url.pathname===receipt.runbookPath||url.pathname===receipt.evidencePath){opened.push(url.pathname);return route.fulfill({contentType:'text/html',body:'<!doctype html><h1>Exact destination record</h1>'});}
  return route.abort();
 });
 try{
  await setup(page);await setup(phone);await page.setViewportSize({width:1280,height:900});
  const js=bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
  const load=async(target:typeof page)=>{await target.goto(origin);await target.addScriptTag({content:js});expect(await target.evaluate(()=>sessionStorage.length)).toBe(0);};
  const desk=(target:typeof page)=>target.getByRole('region',{name:'Existing TechDeck package'});
  await load(page);await desk(page).getByRole('button',{name:'Find existing TechDeck package'}).click();
  await expect(desk(page)).toContainText('Found the original saved package');await expect(desk(page).getByRole('link',{name:'Open saved TechDeck runbook'})).toHaveAttribute('href',receipt.runbookPath);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
  await load(phone);await desk(phone).getByRole('button',{name:'Find existing TechDeck package'}).click();await expect(desk(phone)).toContainText('Found the original saved package');
  await expect(desk(phone).getByRole('link',{name:'Open checksum evidence'})).toHaveAttribute('href',receipt.evidencePath);
  expect(await phone.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await desk(phone).getByRole('link',{name:'Open saved TechDeck runbook'}).click();await expect(phone.getByRole('heading',{name:'Exact destination record'})).toBeVisible();
  expect(opened).toEqual([receipt.runbookPath]);
  bad=true;await load(phone);await desk(phone).getByRole('button',{name:'Find existing TechDeck package'}).click();
  await expect(desk(phone)).toContainText('could not be confirmed');await expect(desk(phone).getByRole('link')).toHaveCount(0);
  expect(reads).toEqual(['GET','GET','GET']);
 }finally{await ctx.close();}
});
