import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
for(const single of [false,true])test(single?'390px worker finishes one exact direction without opening another job':'390px assigned worker acknowledges and requests clarification on exact cross-job scope editions',async({page})=>{
 const tenant='synthetic-tenant',origin='https://work-directions.invalid',base='/api/modules/permit-warranty/my-subcontractor-work';
 let rows=[{id:'one',projectId:'job-a',projectTitle:'East job',title:'Roof scope A',version:1,status:'issued',canRespond:true,edition:1,editionSha256:'a'.repeat(64),trade:'Roofing',workRole:'Installer',workArea:'East roof',scope:'Check actual anchors <site>',due:'2027-02-01',clarificationAnswer:null,responseNote:null},{id:'two',projectId:'job-b',projectTitle:'West job',title:'Roof scope B',version:1,status:'issued',canRespond:true,edition:2,editionSha256:'b'.repeat(64),trade:'Roofing',workRole:'Installer',workArea:'West roof',scope:'Review fastener requirement',due:'2027-02-01',clarificationAnswer:'Current answer',responseNote:null}];
 if(single)rows=rows.slice(0,1);
 let writes=0,original:unknown;
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionMyWorkOrders} from './src/components/industry/ConstructionMyWorkOrders';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionMyWorkOrders tenantId="${tenant}" canWrite openJob={()=>{}}/>);`},write:false,bundle:true,outfile:'my-work-orders.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);
  if(u.pathname===base)return route.fulfill({headers:{'cache-control':'private, no-store'},json:{work:rows,truncated:false,unverified:0}});
  if(u.pathname===base+'/batch'){writes++;const c=r.postDataJSON();expect(c.items.map((x:any)=>[x.id,x.command.decision,x.editionSha256])).toEqual(single?[['one','acknowledged','a'.repeat(64)]]:[['one','acknowledged','a'.repeat(64)],['two','clarification_requested','b'.repeat(64)]]);
   if(writes===1){original=c;return route.fulfill({status:503,headers:{'cache-control':'private, no-store'},json:{error:'Response lost'}});}
   expect(c).toEqual(original);rows=rows.map(row=>{const item=c.items.find((x:any)=>x.id===row.id);return item?{...row,status:item.command.decision,version:2,canRespond:false,responseNote:item.command.note}:row;});return route.fulfill({headers:{'cache-control':'private, no-store'},json:{receipt:{id:'response-batch',requestId:c.requestId,items:c.items.map((x:any)=>({projectId:x.projectId,id:x.id,editionSha256:x.editionSha256,requestId:x.command.requestId,version:2,status:x.command.decision,note:x.command.note,responseReceiptId:'receipt-'+x.id}))},replayed:true}});
  }return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Refresh my current work directions'}).click();
 const fieldCopy=page.getByRole('button',{name:'Download private field direction: Roof scope A'});
 const [download]=await Promise.all([page.waitForEvent('download'),fieldCopy.click()]);
 expect(download.suggestedFilename()).toBe('private-work-direction-edition-1.html');
 const stream=await download.createReadStream();expect(stream).toBeTruthy();const chunks:Buffer[]=[];for await(const chunk of stream!)chunks.push(Buffer.from(chunk));const html=Buffer.concat(chunks).toString('utf8');
 expect(html).toContain('Check actual anchors &lt;site&gt;');expect(html).toContain('a'.repeat(64));expect(html).toContain('No attachment bytes');expect(html).not.toContain('West job');
 await expect(page.getByRole('status')).toContainText('No response or acceptance was recorded.');
 const originalRow=rows[0];rows[0]={...originalRow,version:2};
 await fieldCopy.click();await expect(page.getByRole('alert')).toContainText('The exact work direction changed');expect(writes).toBe(0);
 rows[0]=originalRow;await page.getByRole('button',{name:'Refresh my current work directions'}).click();
 await page.getByLabel('Response for Roof scope A').selectOption('acknowledged');if(!single){await page.getByLabel('Response for Roof scope B').selectOption('clarification_requested');await page.getByLabel('Response note for Roof scope B').fill('Clarify actual fastener requirement.');}
 await page.getByLabel('I reviewed each selected actual scope').check();await page.getByRole('button',{name:single?'Review this work direction response':'Review selected work direction responses'}).click();await page.getByRole('button',{name:single?'Record or recover exact work response':'Record or recover exact work responses'}).click();await expect(page.getByRole('alert')).toContainText('Recover only the original batch');
 await page.getByRole('button',{name:single?'Record or recover exact work response':'Record or recover exact work responses'}).click();await expect(page.getByRole('status')).toContainText(single?'Confirmed 1 internal worker response':'Confirmed 2 internal worker responses');if(single)await expect(page.getByText('Edition 1; acknowledged;', {exact:false})).toBeVisible();expect(writes).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
