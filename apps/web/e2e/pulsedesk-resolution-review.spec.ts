import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px technician reviews exact resolved ticket and returns unfinished work to triage once',async({page})=>{
 const [tenant,ticketId,reviewId]=Array.from({length:3},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42720',endpoint='/api/modules/pulsedesk/tickets/'+ticketId+'/resolution-review',ticket={id:ticketId,version:2,status:'resolved',humanId:'PD-0123'};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PulseDeskResolutionReview} from './src/components/module-shells/PulseDeskResolutionReview';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PulseDeskResolutionReview tenantKey="+JSON.stringify(tenant)+" ticket={"+JSON.stringify(ticket)+"} busy={false} onSaved={()=>{}}/>);"},bundle:true,write:false,outfile:'pulsedesk-resolution-review.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 let writes=0,commandId='';
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});if(url.pathname!==endpoint)return route.abort();
 if(req.method()==='POST'){writes++;const p=req.postDataJSON();commandId=p.commandId;expect(p).toEqual({expectedVersion:2,commandId,decision:'return_to_triage',evidence:'issue_recurred',confirmed:true});return route.abort('failed');}
 return route.fulfill({json:{tenantId:tenant,ticketId,currentVersion:writes?3:2,currentStatus:writes?'triage':'resolved',canReview:!writes,review:writes?{id:reviewId,expectedVersion:2,reviewedVersion:3,decision:'return_to_triage',evidence:'issue_recurred',recordedAt:'2027-01-04T12:00:00Z',commandId}:null},headers:{'Cache-Control':'private,no-store'}});});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByText('Review actual resolution',{exact:true}).click();await page.getByRole('button',{name:'Check current resolution review'}).click();
 await page.getByLabel('Resolution review decision').selectOption('return_to_triage');await expect(page.getByRole('option',{name:'Actual functional check passed'})).toHaveCount(0);await page.getByLabel('Actual operational evidence').selectOption('issue_recurred');
 await expect(page.getByRole('button',{name:'Confirm return to triage'})).toBeDisabled();await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Confirm return to triage'}).click();
 await expect(page.getByRole('status')).toContainText('Exact operational review recorded. No message sent.');await expect(page.getByText('Returned to triage for remaining work')).toBeVisible();expect(writes).toBe(1);await expect(page.getByRole('button',{name:'Confirm return to triage'})).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
