import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
const tenant='fixture-permit-order',host='http://127.0.0.1:42113';
const base='/api/modules/permit-warranty/projects/synthetic-job/subcontractor-work-orders';

for(const stale of [false,true])test('390px manager withdraws exact internal directions '+(stale?'only after reviewing the current response':'without canceling an appointment'),async({page})=>{
 const bundle=await build({stdin:{loader:'tsx',resolveDir:web,contents:`import {createRoot} from 'react-dom/client';
   import {ConstructionSubcontractorOrders} from './src/components/industry/ConstructionSubcontractorOrders';
   localStorage.setItem('activeTenantId', '${tenant}');
   createRoot(document.querySelector('main')).render(<ConstructionSubcontractorOrders tenantId="${tenant}" projectId="synthetic-job" canManage canWrite/>);`},
   bundle:true,write:false,outfile:'permit-order-withdrawal.js',format:'iife',platform:'browser',jsx:'automatic',
   define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
   alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const digest='b'.repeat(64),data={edition:1,editionSha256:digest,receiptId:'known-response',response:'acknowledged',responseNote:'Read exact directions.',
   due:'2026-12-15',trade:'Synthetic field crew',assigneeName:'Synthetic assigned worker',workRole:'Fixture work',workArea:'Fixture bay',
   scope:'Old direction must remain private history.',dispatchId:'same-appointment'};
 let written=false;
 const requests:Record<string,unknown>[]=[];
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==host)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width"><main></main>'});
  expect(req.headers()['x-tenant-id']).toBe(tenant);
  if(req.method()==='GET'&&url.pathname===base)return route.fulfill({json:{eligible:[],orders:[{
   id:'exact-order',title:'Fixture direction',version:written?3:2,status:written&&!stale?'withdrawn':'acknowledged',
   data:{...data,...(written&&!stale?{withdrawalReceiptId:'withdrawal-proof',withdrawalReason:'scope_incorrect'}:{})},
   canWithdraw:!written,canReplace:false,canResolveClarification:false,canRespond:false}]}});
  if(req.method()==='POST'&&url.pathname===base+'/exact-order/withdraw'){
   const request=req.postDataJSON();requests.push(request);
   expect(request).toEqual({expectedVersion:2,expectedEditionSha256:digest,expectedReceiptId:'known-response',
     reasonCode:'scope_incorrect',requestId:expect.stringMatching(/^[a-f0-9-]{36}$/)});
   written=true;
   return route.fulfill(stale?{status:409,json:{error:'The exact current work direction or response changed.'}}:
    {status:201,json:{receipt:{id:'withdrawal-proof',orderId:'exact-order',fromVersion:2,reasonCode:'scope_incorrect'}}});
  }
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto(host);await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
 await page.getByText('Withdraw this internal direction',{exact:true}).click();
 const form=page.getByRole('form',{name:'Withdraw exact work direction'});
 await form.getByLabel('Withdrawal reason').selectOption('scope_incorrect');
 const save=form.getByRole('button',{name:'Record internal withdrawal'});
 await save.click();expect(requests).toHaveLength(0);
 await form.getByRole('checkbox').check();await save.click();
 if(stale){
  await expect(page.getByRole('alert')).toContainText('current work direction or response changed');
  await expect(page.getByRole('heading',{name:'Fixture direction · Edition 1 · Acknowledged'})).toBeVisible();
  await expect(page.getByText(/Receipt withdrawal-proof/)).toHaveCount(0);
 }else{
  await expect(page.getByRole('status')).toHaveText('Internal direction withdrawn. The appointment and prior response are unchanged. No message was sent.');
  await expect(page.getByText(/Receipt withdrawal-proof/)).toBeVisible();
  await expect(page.getByText('Recorded response: Acknowledged · Read exact directions.')).toBeVisible();
 }
 expect(requests).toHaveLength(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
