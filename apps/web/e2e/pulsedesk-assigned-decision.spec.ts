import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px assigned operator escalates exact work blocker once',async({page})=>{
 const [tenant,ticketId,reviewId]=Array.from({length:3},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42720',endpoint='/api/modules/pulsedesk/tickets/'+ticketId+'/assigned-decision',ticket={id:ticketId,version:2,status:'in_progress',humanId:'PD-0123',assignedToUserId:'assigned-user'};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PulseDeskAssignedDecision} from './src/components/module-shells/PulseDeskAssignedDecision';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PulseDeskAssignedDecision tenantKey="+JSON.stringify(tenant)+" ticket={"+JSON.stringify(ticket)+"} busy={false} onSaved={()=>{}}/>);"},bundle:true,write:false,outfile:'pulsedesk-assigned-decision.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 let writes=0,commandId='';
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});if(url.pathname!==endpoint)return route.abort();
 if(req.method()==='POST'){writes++;const p=req.postDataJSON();commandId=p.commandId;expect(p).toEqual({expectedVersion:2,commandId,decision:'escalate',reason:'missing_access',confirmed:true});return route.abort('failed');}
 return route.fulfill({json:{tenantId:tenant,ticketId,currentVersion:writes?3:2,currentStatus:writes?'escalated':'in_progress',canStart:false,canEscalate:!writes,review:writes?{id:reviewId,expectedVersion:2,reviewedVersion:3,decision:'escalate',reason:'missing_access',recordedAt:'2027-01-04T12:00:00Z',commandId}:null},headers:{'Cache-Control':'private,no-store'}});});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByText('Start assigned work or escalate blocker',{exact:true}).click();await page.getByRole('button',{name:'Check assigned work decision'}).click();
 await page.getByLabel('Assigned work outcome').selectOption('escalate');await expect(page.getByRole('option',{name:'Start assigned work'})).toHaveCount(0);await page.getByLabel('Operational blocker').selectOption('missing_access');
 await expect(page.getByRole('button',{name:'Confirm escalation'})).toBeDisabled();await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Confirm escalation'}).click();
 await expect(page.getByRole('status')).toContainText('Exact assigned work decision recorded. No message sent.');await expect(page.getByText('Escalated for manager review')).toBeVisible();expect(writes).toBe(1);await expect(page.getByRole('button',{name:'Confirm escalation'})).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
