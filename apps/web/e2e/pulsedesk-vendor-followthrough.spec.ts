import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px agent updates the exact existing vendor engagement with lost response recovery',async({page})=>{
 const [tenant,ticketId,vendorId,engagementId]=Array.from({length:4},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42724',endpoint='/api/modules/pulsedesk/tickets/'+ticketId+'/vendor-engagements/'+engagementId;
 const ticket={id:ticketId,version:2,status:'waiting_vendor',archivedAt:null},record={id:engagementId,tenantId:tenant,ticketId,vendorOrganizationId:vendorId,version:1,status:'waiting',referenceCode:'OLD-1',expectedAt:null};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PulseDeskVendorFollowThrough} from './src/components/module-shells/PulseDeskVendorFollowThrough';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PulseDeskVendorFollowThrough tenantKey="+JSON.stringify(tenant)+" ticket={"+JSON.stringify(ticket)+" as any} records={["+JSON.stringify(record)+"]} vendors={["+JSON.stringify({id:vendorId,name:'Synthetic Service'})+"] as any} busy={false} onSaved={()=>{}}/>);"},bundle:true,write:false,outfile:'pulsedesk-vendor-followthrough.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 let writes=0,commandId:string|null=null,current=record;
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});if(url.pathname!==endpoint)return route.abort();
 if(req.method()==='PATCH'){writes++;const p=req.postDataJSON();commandId=p.commandId;expect(p).toEqual({expectedVersion:1,expectedTicketVersion:2,commandId,status:'completed',referenceCode:'CONFIRMED-2'});current={...record,status:'completed',referenceCode:'CONFIRMED-2',version:2};return route.abort('failed');}
 return route.fulfill({json:{tenantId:tenant,ticketId,ticketVersion:2,engagement:current,commandId},headers:{'Cache-Control':'private, no-store'}});});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 const panel=page.getByRole('region',{name:'Existing vendor follow-through'});
 await expect(panel).toContainText('Synthetic Service');await expect(panel).toContainText('Status: waiting');
 await panel.getByRole('button',{name:'Review this exact vendor engagement'}).click();
 await panel.getByLabel('Observed vendor status').selectOption('completed');await panel.getByLabel('Vendor reference update').fill('CONFIRMED-2');
 const save=panel.getByRole('button',{name:'Save actual vendor update'});await expect(save).toBeDisabled();await panel.getByRole('checkbox').check();await save.click();
 await expect(panel.getByRole('status')).toContainText('Exact vendor update recorded. No vendor contacted.');await expect(panel).toContainText('Status: completed');await expect(save).toHaveCount(0);expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
