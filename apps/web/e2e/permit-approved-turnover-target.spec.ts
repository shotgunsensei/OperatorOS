import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager checks approved cost/day delta, rejects stale target and recovers native date receipt',async({page})=>{
 const origin='https://turnover.invalid',tenant='synthetic-tenant',path='/api/modules/permit-warranty/projects/job/estimates/estimate/cost-controls/approvals/approval/turnover-target';
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
 import {createRoot} from 'react-dom/client';import {ConstructionApprovedTurnover} from './src/components/industry/ConstructionApprovedTurnover';localStorage.setItem('activeTenantId','${tenant}');
 createRoot(document.getElementById('root')!).render(<ConstructionApprovedTurnover tenantId="${tenant}" projectId="job" estimateId="estimate" approvalId="approval" approvalVersion={1} canWrite onRefresh={()=>document.body.dataset.reloaded='yes'}/>);
 `},write:false,bundle:true,outfile:'turnover-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const approval={id:'approval',version:1,planId:'plan',planVersion:2,reference:'WRITTEN-01',comparisonSha256:'a'.repeat(64),approvedOn:'2026-12-27',scheduleDeltaDays:2,costDeltaCents:12550,beforeAuthorizedCents:100000,afterAuthorizedCents:112550};
 const project={projectId:'job',title:'Warehouse',version:5,targetDate:'2026-12-23',status:'active'};
 let current=project,stale=false,posts=0,receipt:Record<string,unknown>|null=null;
 const review=()=>({project:current,estimate:{id:'estimate',version:3,title:'Accepted baseline'},approval,newTargetDate:stale?'2026-12-26':'2026-12-25',canApply:true,sha256:(stale?'c':'b').repeat(64)});
 await page.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
 expect(u.pathname).toBe(path);expect(r.headers()['x-tenant-id']).toBe(tenant);
 if(r.method()==='POST'){posts++;const command=r.postDataJSON();if(posts===1){stale=true;current={...project,version:6,targetDate:'2026-12-24'};return route.fulfill({status:409,json:{error:'Changed target'}});}
 expect(command.expectedSha256).toBe('c'.repeat(64));receipt={id:'receipt',requestId:command.requestId,recordedAt:'2026-12-28T14:00:00Z',reason:command.reason,facts:review(),projectVersionAfter:7,receiptSha256:'d'.repeat(64)};current={...current,version:7,targetDate:'2026-12-26'};return route.fulfill({status:503,json:{error:'Response lost'}});}
 return route.fulfill({json:{current,review:receipt?null:review(),receipt}});
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Apply approved day offset to internal turnover target'}).click();await expect(page.getByText(/\$125.50/)).toBeVisible();
 const reason=page.getByRole('textbox',{name:/Reason for applying/});await reason.fill('Two days for approved fixture work');await page.getByRole('checkbox').check();
 await page.getByRole('button',{name:'Apply approved internal target change'}).click();await expect(page.getByRole('alert')).toContainText('not confirmed');
 await page.getByRole('button',{name:'Refresh exact turnover review'}).click();await expect(page.getByText('2026-12-26')).toBeVisible();await page.getByRole('checkbox').check();
 await page.getByRole('button',{name:'Apply approved internal target change'}).click();await expect(page.getByText(/applied exactly once/)).toBeVisible();expect(posts).toBe(2);
 await page.getByRole('button',{name:'Refresh project register'}).click();await expect(page.locator('body')).toHaveAttribute('data-reloaded','yes');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
