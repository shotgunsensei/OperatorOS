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
 const clarification={id:'other-order',title:'Question from crew',version:1,status:'clarification_requested',data:{...data,assigneeName:'Synthetic José'},canWithdraw:false,canReplace:false,canResolveClarification:true,canRespond:false};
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
   canWithdraw:!written,canReplace:false,canResolveClarification:false,canRespond:false},clarification]}});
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
 if(!stale){
  const filter=page.getByLabel('Filter issued work orders');
  await expect(filter).toBeVisible({timeout:3000});
  await filter.selectOption('needs-clarification');
  await expect(page.getByText('Showing 1 of 2 loaded work orders.')).toBeVisible();
  await expect(page.getByRole('heading',{name:/Question from crew/})).toBeVisible();
  await expect(form).not.toBeVisible();
  const search=page.getByRole('searchbox',{name:'Find loaded work orders'});
  await search.fill('jose 2026-12-15 crew');
  await expect(page.getByRole('heading',{name:/Question from crew/})).toBeVisible();
  await search.fill('Old direction must remain private');
  await expect(page.getByText('No loaded work orders match this filter.')).toBeVisible();
  await filter.selectOption('all');
  await expect(form).not.toBeVisible();
  await page.getByRole('button',{name:'Clear work-order search'}).click();
  await expect(search).toBeFocused();
  await expect(form.getByLabel('Withdrawal reason')).toHaveValue('scope_incorrect');
 }
 await save.click();expect(requests).toHaveLength(0);
 await form.getByRole('checkbox').check();await save.click();
 if(stale){
  await expect(page.getByRole('alert')).toContainText('current work direction or response changed');
  await expect(page.getByRole('heading',{name:'Fixture direction · Edition 1 · Acknowledged'})).toBeVisible();
  await expect(page.getByText(/Receipt withdrawal-proof/)).toHaveCount(0);
 }else{
  await expect(page.getByRole('status')).toHaveText('Internal direction withdrawn. The appointment and prior response are unchanged. No message was sent.');
  await expect(page.getByText(/Receipt withdrawal-proof/)).toBeVisible();
  await expect(page.getByRole('article').filter({has:page.getByRole('heading',{name:/Fixture direction/})})
    .getByText('Recorded response: Acknowledged · Read exact directions.')).toBeVisible();
 }
 expect(requests).toHaveLength(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px assigned worker rejects a response for a different work-order edition and retries only the original',async({page})=>{
 const bundle=await build({stdin:{loader:'tsx',resolveDir:web,contents:`import {createRoot} from 'react-dom/client';
   import {ConstructionSubcontractorOrders} from './src/components/industry/ConstructionSubcontractorOrders';
   localStorage.setItem('activeTenantId', '${tenant}');
   createRoot(document.querySelector('main')).render(<ConstructionSubcontractorOrders tenantId="${tenant}" projectId="synthetic-job" canManage={false} canWrite/>);`},
   bundle:true,write:false,outfile:'permit-order-response.js',format:'iife',platform:'browser',jsx:'automatic',
   define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
   alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const issued={id:'exact-order',title:'Fixture direction',version:2,status:'issued',canRespond:true,
   canReplace:false,canResolveClarification:false,data:{projectId:'synthetic-job',dispatchId:'same-appointment',edition:1,
     editionSha256:'b'.repeat(64),assigneeId:'assigned-worker',due:'2026-12-15',trade:'Synthetic field crew',workRole:'Fixture work',workArea:'Fixture bay',scope:'Read the fixture instructions.'}};
 const note='Read the exact fixture edition.';
 const saved={...issued,version:3,status:'acknowledged',canRespond:false,
   data:{...issued.data,receiptId:'retained-response',response:'acknowledged',responseNote:note,respondedBy:'assigned-worker'}};
 const answered={...saved,id:'historical-order',title:'Earlier accepted direction'};
 let reads=0;
 const writes:Record<string,unknown>[]=[];
 await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.origin!==host)return route.abort();
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width"><main></main>'});
   if(req.method()==='GET'&&url.pathname===base){reads++;return route.fulfill({json:{eligible:[],orders:[writes.length>1?saved:issued,answered]}});}
   if(req.method()==='POST'&&url.pathname===base+'/exact-order/respond'){
     writes.push(req.postDataJSON());
     return route.fulfill({json:{workOrder:writes.length===1?{...saved,data:{...saved.data,editionSha256:'c'.repeat(64)}}:saved,replayed:writes.length>1}});
   }
   return route.abort();
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto(host);await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
 await page.getByLabel('Notes for the manager').fill(note);
 const filter=page.getByLabel('Filter issued work orders');
 await filter.selectOption('needs-response');
 await expect(page.getByRole('heading',{name:/Earlier accepted direction/})).toHaveCount(0);
 await expect(filter.getByRole('option',{name:'Needs manager answer'})).toHaveCount(0);
 await filter.selectOption('acknowledged');
 await expect(page.getByRole('heading',{name:/Earlier accepted direction/})).toBeVisible();
 await expect(page.getByLabel('Notes for the manager')).not.toBeVisible();
 await filter.selectOption('all');
 await expect(page.getByLabel('Notes for the manager')).toHaveValue(note);
 expect(reads).toBe(1);expect(writes).toEqual([]);
 const response=page.getByRole('button',{name:'Record written response'});
 await response.click();
 await expect(page.getByRole('alert')).toContainText('The exact work-order receipt was not confirmed.');
 await expect(page.getByRole('status')).toHaveCount(0);
 await expect(page.getByLabel('Notes for the manager')).toHaveValue(note);
 expect(writes).toHaveLength(1);
 await response.click();
 await expect(page.getByRole('status')).toHaveText('Response recorded for this exact work-order edition.');
 await expect(page.getByRole('article').filter({has:page.getByRole('heading',{name:/Fixture direction/})})
   .getByText('Recorded response: Acknowledged · '+note)).toBeVisible();
 expect(writes).toEqual(Array(2).fill({expectedVersion:2,decision:'acknowledged',note,requestId:expect.any(String)}));
 expect(writes[1]).toEqual(writes[0]);
});

for(const lost of [false,true])test('390px clarification '+(lost?'recovers the retained exact same-worker edition without reposting':'refuses an unrelated successor and keeps the answer draft'),async({page})=>{
 const bundle=await build({stdin:{loader:'tsx',resolveDir:web,contents:`import {createRoot} from 'react-dom/client';
   import {ConstructionSubcontractorOrders} from './src/components/industry/ConstructionSubcontractorOrders';
   localStorage.setItem('activeTenantId', '${tenant}');
   createRoot(document.querySelector('main')).render(<ConstructionSubcontractorOrders tenantId="${tenant}" projectId="synthetic-job" canManage canWrite/>);`},
   bundle:true,write:false,outfile:'permit-clarification-receipt.js',format:'iife',platform:'browser',jsx:'automatic',
   define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
   alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const digest='b'.repeat(64),answer='Use the exact previously approved reinforcement note.';
 const data={projectId:'synthetic-job',chainId:'chain-one',edition:2,editionSha256:digest,receiptId:'question-one',
   response:'clarification_requested',responseNote:'Which reinforcement note?',respondedBy:'assigned-one',assigneeId:'assigned-one',
   due:'2026-12-20',trade:'Synthetic crew',assigneeName:'Assigned worker',workRole:'Fixture work',workArea:'Fixture bay',
   scope:'Install the fictional gate under the issued plan.',dispatchId:'same-appointment'};
 const opened={id:'original-question',title:'Fixture gate question',version:4,status:'clarification_requested',data,
   canWithdraw:true,canReplace:true,canResolveClarification:true,canRespond:false};
 const {receiptId,response,responseNote,respondedBy,...old}=data;
 expect([receiptId,response,responseNote,respondedBy]).toHaveLength(4);
 const edition={id:'retained-next',title:opened.title,version:1,status:'issued',canWithdraw:true,canReplace:true,
   canResolveClarification:false,canRespond:false,data:{...old,edition:3,editionSha256:'c'.repeat(64),previousId:opened.id,
     clarificationReceiptId:'question-one',clarificationPriorEditionSha256:digest,clarificationAnswer:answer,clarificationAnsweredBy:'manager-one'}};
 const history={...opened,version:5,status:'superseded',canWithdraw:false,canReplace:false,canResolveClarification:false,
   data:{...data,successorId:edition.id}};
 const writes:Record<string,unknown>[]=[];
 let reads=0;
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==host)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width"><main></main>'});
  expect(req.headers()['x-tenant-id']).toBe(tenant);
  if(req.method()==='GET'&&url.pathname===base){
   reads++;
   return route.fulfill({json:{eligible:[],orders:writes.length&&lost?[history,edition]:[opened]}});
  }
  if(req.method()==='POST'&&url.pathname===base+'/'+opened.id+'/resolve-clarification'){
   const input=req.postDataJSON();
   expect(input).toEqual({expectedVersion:4,expectedReceiptId:'question-one',expectedEditionSha256:digest,
     answer,requestId:expect.stringMatching(/^[a-f0-9-]{36}$/)});
   writes.push(input);
   if(lost)return route.abort('failed');
   return route.fulfill({status:201,json:{workOrder:{...edition,data:{...edition.data,assigneeId:'wrong-worker'}},replayed:false}});
  }
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto(host);await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
 await page.getByText('Answer this exact worker question',{exact:true}).click();
 await page.getByLabel('Manager clarification answer').fill(answer);
 await page.getByRole('button',{name:'Issue clarified edition for reacknowledgment'}).click();
 if(lost){
  await expect(page.getByRole('status')).toContainText('Verified the retained clarified edition');
  await expect(page.getByText(/This new edition requires a fresh worker response/)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
 }else{
  await expect(page.getByRole('alert')).toContainText('Could not verify the exact clarified edition');
  await expect(page.getByLabel('Manager clarification answer')).toHaveValue(answer);
  await expect(page.getByRole('status')).toHaveCount(0);
 }
 expect(reads).toBe(2);
 expect(writes).toHaveLength(1);
});

test('390px Permit manager confirms only the exact issued work order and keeps the draft for retry',async({page})=>{
 const bundle=await build({stdin:{loader:'tsx',resolveDir:web,contents:`import {createRoot} from 'react-dom/client';
   import {ConstructionSubcontractorOrders} from './src/components/industry/ConstructionSubcontractorOrders';
   localStorage.setItem('activeTenantId', '${tenant}');
   createRoot(document.querySelector('main')).render(<ConstructionSubcontractorOrders tenantId="${tenant}" projectId="synthetic-job" canManage canWrite/>);`},
   bundle:true,write:false,outfile:'permit-order-issue.js',format:'iife',platform:'browser',jsx:'automatic',
   define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
   alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const binding={id:'crew-slot',name:'Assigned Example',assigneeId:'worker-one',title:'Cable pass',
   crew:'Electric',workArea:'Bay three',endsAt:'2027-01-01T18:00:00Z'};
 const commands:Record<string,unknown>[]=[];
 const directions={dispatchId:binding.id,title:'Cable labels',trade:'Electric',workRole:'Inspect labels',
  scope:'Read the existing labels before opening a panel.',due:'2027-01-01'};
 let saved:Record<string,unknown>|undefined;
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==host)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width"><main></main>'});
  if(url.pathname!==base)return route.abort();
  expect(req.headers()['x-tenant-id']).toBe(tenant);
  if(req.method()==='GET')return route.fulfill({json:{eligible:[binding],orders:saved?[saved]:[]}});
  expect(req.method()).toBe('POST');
  const command=req.postDataJSON();
  commands.push(command);
  expect(command).toEqual({...directions,requestId:expect.stringMatching(/^[a-f0-9-]{36}$/)});
  const data={...directions,projectId:'synthetic-job',assigneeId:binding.assigneeId,
   assigneeName:binding.name,crew:binding.crew,workArea:binding.workArea,edition:1,previousId:null,
   chainId:command.requestId,editionSha256:'c'.repeat(64)};
  saved={id:'new-direction',title:directions.title,status:'issued',version:1,canReplace:true,canRespond:false,
   canResolveClarification:false,data};
  return route.fulfill({status:commands.length===1?201:200,json:{workOrder:commands.length===1?
   {...saved,data:{...data,assigneeId:'different-worker'}}:saved}});
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto(host);await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
 await page.getByText('New subcontractor work order',{exact:true}).click();
 await page.getByLabel('Current named job assignment').selectOption(binding.id);
 await page.getByLabel('Internal work-order title').fill(directions.title);
 await page.getByLabel('Subcontractor or trade label').fill(directions.trade);
 await page.getByLabel('Assigned work role').fill(directions.workRole);
 const scope=page.getByRole('textbox',{name:'Exact work instructions',exact:true});
 await scope.fill(directions.scope);
 await page.getByLabel('Internal due date').fill(directions.due);
 const issue=page.getByRole('button',{name:'Issue internal work order',exact:true});
 await issue.click();
 await expect(page.getByRole('alert')).toContainText('The exact issued work order was not confirmed',{timeout:2000});
 await expect(scope).toHaveValue(directions.scope);
 await expect(page.getByText('Internal work order issued. No message was sent.',{exact:true})).toHaveCount(0);
 await issue.click();
 await expect(page.getByRole('status')).toHaveText('Internal work order issued. No message was sent.');
 expect(commands).toHaveLength(2);
 expect(commands[1]).toEqual(commands[0]);
});
