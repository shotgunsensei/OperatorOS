import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
const root='http://127.0.0.1:42639',tenant='fixture-permit-return',project='synthetic-job',base='/api/modules/permit-warranty/projects/'+project+'/subcontractor-work-orders';

test('PW-11 phone worker returns exact direction; manager explicitly reissues to different current worker',async({page})=>{
 const bundle=await build({stdin:{loader:'tsx',resolveDir:web,contents:`import {createRoot} from 'react-dom/client';
   import {ConstructionSubcontractorOrders} from './src/components/industry/ConstructionSubcontractorOrders';
   localStorage.setItem('activeTenantId','${tenant}');
   const m=new URL(location.href).searchParams.get('manager')==='1';
   createRoot(document.querySelector('main')).render(<ConstructionSubcontractorOrders tenantId="${tenant}" projectId="${project}" canManage={m} canWrite/>);`},
   bundle:true,write:false,outfile:'pw11-return.js',format:'iife',platform:'browser',jsx:'automatic',
   define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
   alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const issued={id:'exact-order',title:'Synthetic roof inspection',version:1,status:'issued',canRespond:true,
   canReplace:false,canResolveClarification:false,canWithdraw:false,data:{projectId:project,chainId:'original-chain',dispatchId:'original-dispatch',
     edition:1,editionSha256:'b'.repeat(64),assigneeId:'worker-original',assigneeName:'Synthetic crew',due:'2027-04-12',
     trade:'Roofing',workRole:'Inspect anchors',workArea:'Roof bay',scope:'Review the approved anchor scope.'}};
 const reason='Required equipment is unavailable.';
 const returned={...issued,version:2,status:'unable_to_accept',canRespond:false,data:{...issued.data,
   response:'unable_to_accept',responseNote:reason,respondedBy:'worker-original',receiptId:'exact-return-receipt'}};
 const bindings=[{id:'original-dispatch',assigneeId:'worker-original',name:'Synthetic crew',title:'Original duty',crew:'Fixture',workArea:'Roof bay',endsAt:'2027-04-12T16:00:00.000Z'},
   {id:'same-person-second-duty',assigneeId:'worker-original',name:'Synthetic crew',title:'Other duty',crew:'Fixture',workArea:'Roof bay',endsAt:'2027-04-12T18:00:00.000Z'},
   {id:'alternate-dispatch',assigneeId:'worker-alternate',name:'Synthetic crew',title:'Alternate duty',crew:'Fixture',workArea:'Roof bay',endsAt:'2027-04-12T16:00:00.000Z'}];
 const successor={...issued,id:'new-order',version:1,canRespond:false,data:{...issued.data,dispatchId:'alternate-dispatch',assigneeId:'worker-alternate',
   edition:2,previousId:'exact-order',editionSha256:'c'.repeat(64)}};
 let manager=false,stored=false,reissued=false;
 const requests:{path:string;body:Record<string,unknown>}[]=[];
 await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.origin!==root)return route.abort();
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width"><main></main>'});
   expect(req.headers()['x-tenant-id']).toBe(tenant);
   if(req.method()==='GET'&&url.pathname===base){
     const item=stored?{...returned,canReplace:manager&&!reissued,canWithdraw:manager&&!reissued,
       ...(reissued?{status:'superseded',version:3,data:{...returned.data,successorId:successor.id}}:{})}:issued;
     return route.fulfill({json:{eligible:manager?bindings:[],orders:reissued?[item,successor]:[item]}});
   }
   if(req.method()==='POST'&&url.pathname===base+'/exact-order/respond'){
     const body=req.postDataJSON();requests.push({path:url.pathname,body});
     expect(body).toMatchObject({expectedVersion:1,decision:'unable_to_accept',note:reason,requestId:expect.any(String)});
     stored=true;return route.fulfill({json:{workOrder:returned}});
   }
   if(req.method()==='POST'&&url.pathname===base+'/exact-order/replace'){
     const body=req.postDataJSON();requests.push({path:url.pathname,body});
     expect(body).toMatchObject({dispatchId:'alternate-dispatch',expectedVersion:2,reason:'Manager reviewed the returned work.',requestId:expect.any(String)});
     reissued=true;return route.fulfill({status:201,json:{workOrder:successor}});
   }
   return route.abort();
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto(root);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByLabel('Response to this exact edition').selectOption('unable_to_accept');
 await page.getByRole('button',{name:'Record written response'}).click();
 await expect(page.getByRole('alert')).toContainText('Explain why');
 expect(requests).toHaveLength(0);
 await page.getByLabel('Notes for the manager').fill(reason);
 await page.getByRole('button',{name:'Record written response'}).click();
 await expect(page.getByRole('status')).toContainText('returned');
 await expect(page.getByRole('heading',{name:/Unable to accept/})).toBeVisible();
 await expect(page.getByText(reason,{exact:false})).toBeVisible();
 await expect(page.getByRole('button',{name:'Record written response'})).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
 manager=true;await page.setViewportSize({width:1366,height:900});await page.goto(root+'/?manager=1');
 await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await expect(page.getByRole('heading',{name:/Unable to accept/})).toBeVisible();
 await expect(page.getByText('Answer this exact worker question')).toHaveCount(0);
 await page.getByText('Reissue to another current worker',{exact:true}).click();
 const returnedCard=page.getByRole('article').filter({has:page.getByRole('heading',{name:/Unable to accept/})});
 const select=returnedCard.getByLabel('Current named job assignment');
 await expect(select).toHaveValue('');
 expect(await select.locator('option').evaluateAll(opts=>opts.map(o=>(o as HTMLOptionElement).value))).toEqual(['','alternate-dispatch']);
 await select.selectOption('alternate-dispatch');
 await returnedCard.getByLabel('Reason for replacing this edition').fill('Manager reviewed the returned work.');
 await returnedCard.getByRole('button',{name:'Issue replacement edition'}).click();
 await expect(page.getByRole('status')).toContainText('Replacement issued');
 await expect(page.getByRole('heading',{name:/Edition 2.*Issued internally/})).toBeVisible();
 await expect(page.getByText(reason,{exact:false})).toBeVisible();
 expect(requests).toHaveLength(2);
});

test('390px assigned scope completion verifies lost report response and independent manager receipt',async({page})=>{
 const bundle=await build({stdin:{loader:'tsx',resolveDir:web,contents:`import {createRoot} from 'react-dom/client';import {ConstructionWorkOrderCompletion as Panel} from './src/components/industry/ConstructionWorkOrderCompletion';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.querySelector('main')).render(<Panel tenantId="${tenant}" projectId="${project}" orderId="exact-order" orderVersion={2} editionSha256="${'b'.repeat(64)}" canWrite/>);`},bundle:true,write:false,outfile:'pw11-completion.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const path=base+'/exact-order/work-completion',basis={orderId:'exact-order',orderVersion:2,editionSha256:'b'.repeat(64),assigneeId:'worker',startsAt:'2026-01-01T10:00:00Z',endsAt:'2040-01-01T11:00:00Z'},sha='a'.repeat(64),today=new Date().toISOString().slice(0,10);let manager=false,writes=0;const history:Record<string,unknown>[]=[];
 await page.setViewportSize({width:390,height:844});await page.route('**/*',async r=>{const u=new URL(r.request().url());if(u.origin!==root)return r.abort();if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});if(u.pathname!==path)return r.abort();
  if(r.request().method()==='POST'){const c=r.request().postDataJSON();writes++;expect(c).toMatchObject({expectedBasisSha256:sha,action:manager?'verify':'report',previousReceiptId:manager?'report-1':null});const item={...c,id:manager?'verify-1':'report-1',basis,basisSha256:sha,recordedAt:new Date().toISOString()};history.push(item);return r.abort('failed');}
  return r.fulfill({headers:{'cache-control':'private, no-store'},json:{orderId:'exact-order',basis,basisSha256:sha,history,canReport:!manager&&history.length===0,canReview:manager&&history.length===1,current:true}});
 });
 const load=async()=>{await page.goto(root);await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByText('Assigned scope completion and independent review',{exact:true}).click();await page.getByRole('button',{name:'Load exact scope completion'}).click();};
 await load();await page.getByLabel('Actual completed work date').fill(today);await page.getByLabel('Opaque proof reference').fill('PROOF-1');await page.getByLabel('Actual completed scope summary').fill('Checked specified anchors.');await page.getByLabel('I performed this scope',{exact:false}).check();await page.getByRole('button',{name:'Report actual scope completion'}).click();await expect(page.getByRole('status')).toContainText('Exact scope completion receipt verified');expect(writes).toBe(1);
 manager=true;await load();await page.getByLabel('Independent review observation').fill('Checked referenced actual evidence.');await page.getByLabel('I independently checked',{exact:false}).check();await page.getByRole('button',{name:'Verify internal completed scope'}).click();await expect(page.getByRole('status')).toContainText('Exact scope completion receipt verified');await expect(page.getByText('Independently verified internal scope')).toBeVisible();expect(writes).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
