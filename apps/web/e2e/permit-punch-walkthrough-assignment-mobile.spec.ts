import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager assigns all room issues with distinct native proof and recovers lost response',async({page})=>{
 const tenant='synthetic-tenant',origin='https://walkthrough.invalid',base='/api/modules/permit-warranty/projects/job/punch-list';
 const team=[{id:'worker-a',name:'Worker A'},{id:'worker-b',name:'Worker B'}];
 const evidence=[{id:'proof-a',title:'Cover photo',data:{reference:'BEFORE-A'}},{id:'proof-b',title:'Joint photo',data:{reference:'BEFORE-B'}}];
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
 import {createRoot} from 'react-dom/client';import {ConstructionPunchWalkthrough} from './src/components/industry/ConstructionPunchWalkthrough';localStorage.setItem('activeTenantId','${tenant}');
 createRoot(document.getElementById('root')!).render(<ConstructionPunchWalkthrough tenantId="${tenant}" projectId="job" team={${JSON.stringify(team)}} evidence={${JSON.stringify(evidence)}} disabled={false} onBusy={()=>{}} onRefresh={async()=>{document.body.dataset.refreshed='true'}}/>);
 `},write:false,bundle:true,outfile:'walkthrough-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 let receipt:{requestId:string;id:string;location:string;assigned:unknown[]}|undefined,writes=0,reads=0;
 await page.route('**/*',async route=>{
   const r=route.request(),url=new URL(r.url());if(url.origin!==origin)return route.abort();
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
   expect(r.headers()['x-tenant-id']).toBe(tenant);
   if(url.pathname===base+'/walkthrough-review'){const input=r.postDataJSON();expect(input.location).toBe('East stairwell');expect(input.items.map((i:{beforeEvidenceId:string})=>i.beforeEvidenceId)).toEqual(['proof-a','proof-b']);return route.fulfill({json:{review:{projectId:'job',location:input.location,sha256:'a'.repeat(64),rows:input.items.map((i:Record<string,string>,ix:number)=>({...i,proof:{reference:evidence[ix].data.reference,observed:'2026-12-28'}}))}}});}
   if(url.pathname===base+'/walkthrough-apply'){writes++;const command=r.postDataJSON();expect(command.expectedSha256).toBe('a'.repeat(64));receipt={id:'saved',requestId:command.requestId,location:command.input.location,assigned:command.input.items.map((i:Record<string,string>,ix:number)=>({...i,id:'native-'+ix,version:1,location:command.input.location}))};return route.fulfill({status:503,json:{error:'Response lost'}});}
   if(url.pathname===base+'/walkthrough-receipts/'+receipt?.requestId){reads++;return route.fulfill({json:{receipt}});}
   return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await expect(page.getByRole('group',{name:'Issue 1',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'Assign a complete room walkthrough',exact:true}).click();
 await page.getByLabel('Walkthrough room or location').fill('East stairwell');
 for(let i=0;i<2;i++){const group=page.getByRole('group',{name:'Issue '+(i+1),exact:true});await group.getByLabel('Issue title').fill(i?'Repair joint':'Replace cover');await group.getByLabel('Issue '+(i+1)+' trade',{exact:true}).fill(i?'Trim':'Electrical');await group.getByLabel('Issue '+(i+1)+' worker',{exact:true}).selectOption(team[i].id);await group.getByLabel('Issue '+(i+1)+' before-work evidence',{exact:true}).selectOption(evidence[i].id);await group.getByLabel('Work instructions').fill('Complete exact defect.');}
 await page.getByRole('button',{name:'Assign a complete room walkthrough',exact:true}).click();await expect(page.getByRole('group',{name:'Issue 1',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'Assign a complete room walkthrough',exact:true}).click();await expect(page.getByLabel('Issue 1 worker',{exact:true})).toHaveValue('worker-a');
 await page.getByRole('button',{name:'Review room assignments'}).click();await expect(page.getByRole('region',{name:'Reviewed room assignments'}).getByText(/BEFORE-B/)).toBeVisible();
 await page.getByRole('button',{name:'Assign all reviewed room issues'}).click();await expect(page.getByRole('status')).toContainText('2 native punch items assigned');expect(writes).toBe(1);expect(reads).toBe(1);await expect(page.locator('body')).toHaveAttribute('data-refreshed','true');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
