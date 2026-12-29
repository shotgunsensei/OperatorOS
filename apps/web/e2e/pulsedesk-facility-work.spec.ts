import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px manager independently closes one exact resolved facility task',async({page})=>{
 const [tenant,requestId,worker,oldReceipt,newReceipt,ticketId]=Array.from({length:6},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42728',endpoint='/api/modules/pulsedesk/facility-requests/'+requestId+'/work';
 const record={id:requestId,tenantId:tenant,title:'Synthetic repair',status:'resolved',version:3,assignedToUserId:worker,requestType:'maintenance',priority:'normal',locationLabel:'Studio',ticketId};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PulseDeskFacilityWork} from './src/components/module-shells/PulseDeskFacilityWork';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PulseDeskFacilityWork tenantKey="+JSON.stringify(tenant)+" records={["+JSON.stringify(record)+"]} assignees={["+JSON.stringify({id:worker,name:'Synthetic technician'})+"] as any} busy={false} onSaved={()=>{}}/>);"},bundle:true,write:false,outfile:'pulsedesk-facility-work.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 let writes=0,commandId:string|null=null;
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});if(url.pathname!==endpoint)return route.abort();
 if(req.method()==='POST'){writes++;const p=req.postDataJSON();commandId=p.commandId;expect(p).toEqual({expectedVersion:3,commandId,action:'close',assignee:null,confirmed:true});return route.abort('failed');}
 return route.fulfill({json:{tenantId:tenant,request:writes?{...record,status:'closed',version:4}:record,actions:writes?[]:['close','return'],receipt:writes?{id:newReceipt,expectedVersion:3,savedVersion:4,commandId,action:'close',assignee:worker,fromStatus:'resolved',toStatus:'closed',recordedAt:'2027-01-04T12:00:00Z'}:{id:oldReceipt,expectedVersion:2,savedVersion:3,commandId:null,action:'resolve',assignee:worker,fromStatus:'in_progress',toStatus:'resolved',recordedAt:'2027-01-04T11:00:00Z'}},headers:{'Cache-Control':'private, no-store'}});});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 const panel=page.getByRole('region',{name:'Facility work follow-through'});await panel.getByText('Synthetic repair | resolved').click();
 await panel.getByRole('button',{name:'Review exact facility work'}).click();await panel.getByLabel('Actual facility action').selectOption('close');
 const save=panel.getByRole('button',{name:'Record facility work decision'});await expect(save).toBeDisabled();await panel.getByRole('checkbox').check();await save.click();
 await expect(panel.getByRole('status')).toContainText('Exact facility work decision recorded. Linked ticket and notifications unchanged.');await expect(panel.getByText('Synthetic repair | closed')).toBeVisible();expect(writes).toBe(1);await expect(save).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
