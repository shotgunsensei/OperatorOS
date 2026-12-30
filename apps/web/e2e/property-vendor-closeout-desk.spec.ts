import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47851';
const root='/api/modules/hoa-property-management/vendor-closeout-reviews';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyVendorCloseout from './PropertyVendorCloseout';
      createRoot(document.getElementById('root')!).render(<PropertyVendorCloseout tenantId={${JSON.stringify(tenantId)}}/>);`,
    loader:'tsx',
  },tsconfig:resolve(import.meta.dirname,'../tsconfig.json'),define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},
    bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',outdir:resolve(import.meta.dirname,'.virtual-hoa')});
  const javascript=app.outputFiles.find(file=>file.path.endsWith('.js'));
  const stylesheet=app.outputFiles.find(file=>file.path.endsWith('.css'));
  if(!javascript)throw new Error('Portal browser fixture bundle missing');
  await context.addInitScript(value=>{localStorage.setItem('activeTenantId',value);},tenantId);
  await context.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/portal')return route.fulfill({contentType:'text/html',body:
      '<!doctype html><html lang="en"><head><title>Private property portal</title><link rel="stylesheet" href="/portal.css"></head><body><div id="root"></div><script src="/portal.js"></script></body></html>'});
    if(url.pathname==='/portal.js')return route.fulfill({contentType:'application/javascript',body:javascript.text});
    if(url.pathname==='/portal.css')return route.fulfill({contentType:'text/css',body:stylesheet?.text??''});
    if(url.pathname!==root&&!url.pathname.startsWith(root+'/'))return route.fulfill({status:404});
    const body=req.postData()?req.postDataJSON():null;
    const result=fixture({path:url.pathname.slice(root.length),method:req.method(),headers:req.headers(),body});
    if(result.abort)return route.abort('failed');
    return route.fulfill({status:result.status,json:result.body??{},headers:{'cache-control':'no-store'}});
  });
}

async function openFixture(page:Page) {
  const errors:string[]=[];
  let access=false;
  page.on('pageerror',error=>errors.push(error.message));
  page.on('response',response=>{if(response.url()===origin+root+'/work-options')access=true;});
  await page.goto(origin+'/portal');
  await expect.poll(()=>access||errors.length>0,{message:'Ownership fixture never fetched access or surfaced a runtime error'}).toBe(true);
  expect(errors,'Preventive fixture runtime errors').toEqual([]);
}

test('390px closeout desk matches an exact quote and accepted invoice for an independent reviewer',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const jobId=randomUUID();
  let view:Record<string,unknown>|null=null;
  let accepted=false;
  let independent=false;
  let approved=0;
  let withheld=false,overviewReads=0,wrongReview=false;
  const earlier={id:randomUUID(),jobId:randomUUID(),quoteReference:"Previously reviewed quote",state:"reviewed"};
  await installBundle(context,({path,method,body,headers})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(path==='/work-options')return {status:200,body:{jobs:view?[]:[{id:jobId,state:'dispatched'}]}};
    if(path===''){overviewReads++;return {status:200,body:{reviews:view?[earlier,view]:[earlier]}};}
    if(method==='PUT'&&!path.endsWith('/invoice')&&!path.endsWith('/confirm')){
      expect(body).toEqual({jobId,quoteReference:'Synthetic quote 14',quoteCents:10001});
      view={id:path.split('/')[1],jobId,quoteReference:'Synthetic quote 14',quoteCents:10001,
        quoteAt:'2026-12-13T02:00:00.000Z',invoiceReference:null,invoiceCents:null,invoiceAt:null,varianceReason:null,
        varianceCents:null,approvedAt:null,digest:'a'.repeat(64),state:'quoted'};
      return {status:201,body:view};
    }
    if(path.endsWith('/invoice')&&method==='PUT'&&view){
      expect(accepted).toBe(true);
      expect(body).toEqual({invoiceReference:'Synthetic invoice 14',invoiceCents:10789,
        varianceReason:'Fasteners recorded in the synthetic scope.'});
      view={...view,invoiceReference:'Synthetic invoice 14',invoiceCents:10789,varianceCents:788,
        varianceReason:'Fasteners recorded in the synthetic scope.',invoiceAt:'2026-12-13T03:00:00.000Z',
        digest:'b'.repeat(64),state:'invoice_recorded'};
      return {status:200,body:view};
    }
    if(path.endsWith('/confirm')&&method==='PUT'&&view){
      expect(independent).toBe(true);
      expect(body).toEqual({digest:'b'.repeat(64),internalOnlyConfirmed:true});
      approved++;
      view={...view,state:'reviewed',approvedAt:'2026-12-13T04:30:00.000Z'};
      return {status:0,abort:true};
    }
    if(method==='GET'&&view&&path==='/'+view.id)return {status:200,body:{review:wrongReview?{...view,jobId:randomUUID()}:view,
      workAccepted:accepted,canReview:independent&&view.state==='invoice_recorded',
      internalCostReview:!withheld&&view.state==='reviewed'?{reviewId:view.id,jobId,quoteCents:10001,invoiceCents:10789,
        varianceCents:788,reviewedAt:view.approvedAt,sourceDigest:view.digest,sourceSeal:'c'.repeat(64)}:null}};
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('combobox',{name:'Existing work assignment',exact:true}).selectOption(jobId);
  await page.getByLabel('Quote reference',{exact:true}).fill('Synthetic quote 14');
  await page.getByLabel('Quote amount (USD)',{exact:true}).fill('100.01');
  await page.getByRole('button',{name:'Save verified quote',exact:true}).click();
  await expect(page.getByText('Accept the work and its completion proof before recording the invoice.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Record verified actual',exact:true})).toHaveCount(0);
  accepted=true;
  await page.getByRole('button',{name:'Reload this closeout',exact:true}).click();
  await page.getByLabel('Invoice reference',{exact:true}).fill('Synthetic invoice 14');
  await page.getByLabel('Invoice amount (USD)',{exact:true}).fill('107.89');
  await page.getByLabel('Variance reason',{exact:true}).fill('Fasteners recorded in the synthetic scope.');
  await page.getByRole('button',{name:'Record verified actual',exact:true}).click();
  await expect(page.getByText('$7.88',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Confirm internal review',exact:true})).toHaveCount(0);
  independent=true;
  await page.reload();
  const filter=page.getByRole('combobox',{name:'Filter loaded closeouts'});
  const selector=page.getByRole('combobox',{name:'Open closeout record',exact:true});
  await filter.selectOption('invoice_recorded',{timeout:2000});
  await expect(selector.getByRole('option',{name:/Previously reviewed quote/})).toHaveCount(0);
  await expect(selector.getByRole('option',{name:'Synthetic quote 14 · Actual recorded'})).toHaveCount(1);
  expect(overviewReads).toBe(2);
  expect(approved).toBe(0);
  await selector.selectOption({label:'Synthetic quote 14 · Actual recorded'});
  await page.getByRole('checkbox',{name:/I independently verified/}).check();
  await filter.selectOption('reviewed');
  await expect(page.getByRole('checkbox',{name:/I independently verified/})).toBeChecked();
  await expect(page.getByText('The open closeout stays visible.')).toBeVisible();
  expect(approved).toBe(0);
  await page.getByRole('button',{name:'Confirm internal review',exact:true}).click();
  const check=page.getByRole('button',{name:'Check saved internal review',exact:true});
  await expect(check).toBeVisible({timeout:3000});
  await expect(page.getByRole('button',{name:'Retry the same review',exact:true})).toHaveCount(0);
  wrongReview=true;
  await check.click();
  await expect(page.getByRole('alert')).toContainText('Could not verify this exact internal review.');
  await expect(page.getByRole('button',{name:'Download printable work-cost review',exact:true})).toHaveCount(0);
  expect(approved).toBe(1);
  wrongReview=false;
  await check.click();
  await expect(page.getByText('Independent internal review recorded. No funds were moved.',{exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Internally reviewed',exact:true})).toBeVisible();
  expect(approved).toBe(1);
  const handoff=page.getByRole('button',{name:'Download printable work-cost review',exact:true});
  const [file]=await Promise.all([page.waitForEvent('download'),handoff.click()]);
  expect(file.suggestedFilename()).toMatch(/^hoa-internal-work-cost-[a-f0-9-]+\.html$/);
  const stream=await file.createReadStream();
  let contents='';
  for await(const chunk of stream)contents+=String(chunk);
  expect(contents).toContain('No paid status, funds transfer, amount due, tax advice, or accounting entry is asserted.');
  expect(contents).toContain('$7.88');
  expect(contents).not.toContain('Synthetic invoice 14');
  expect(contents).not.toContain('Fasteners');
  expect(contents).not.toContain('<script');
  withheld=true;
  await handoff.click();
  await expect(page.getByRole('alert')).toContainText('Nothing was downloaded.');
  await expect(handoff).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px retries only after a current read confirms the same internal review is unrecorded',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const record={id:randomUUID(),jobId:randomUUID(),quoteReference:'Synthetic original quote',quoteCents:10001,
    invoiceReference:'Synthetic invoice',invoiceCents:10001,varianceCents:0,varianceReason:null,
    digest:'d'.repeat(64),state:'invoice_recorded',approvedAt:null};
  let reviewed=false;
  const puts:unknown[]=[];
  await installBundle(context,({path,method,body})=>{
    if(path==='/work-options')return {status:200,body:{jobs:[]}};
    if(path==='')return {status:200,body:{reviews:[record]}};
    const view=()=>reviewed?{...record,state:'reviewed',approvedAt:'2026-12-13T04:30:00.000Z'}:record;
    if(path==='/'+record.id&&method==='GET')return {status:200,body:{review:view(),workAccepted:true,canReview:!reviewed}};
    if(path==='/'+record.id+'/confirm'&&method==='PUT'){
      puts.push(body);
      if(puts.length===1)return {status:0,abort:true};
      reviewed=true;
      return {status:200,body:view()};
    }
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('combobox',{name:'Open closeout record',exact:true}).selectOption(record.id);
  await page.getByRole('checkbox',{name:/I independently verified/}).check();
  await page.getByRole('button',{name:'Confirm internal review',exact:true}).click();
  const check=page.getByRole('button',{name:'Check saved internal review',exact:true});
  const resend=page.getByRole('button',{name:'Retry the same review',exact:true});
  await expect(check).toBeVisible();
  await expect(resend).toHaveCount(0);
  await check.click();
  await expect(resend).toBeVisible();
  expect(puts).toEqual([{digest:record.digest,internalOnlyConfirmed:true}]);
  await resend.click();
  await expect(page.getByText('Independent internal review recorded. No funds were moved.',{exact:true})).toBeVisible();
  expect(puts).toEqual([{digest:record.digest,internalOnlyConfirmed:true},{digest:record.digest,internalOnlyConfirmed:true}]);
});

test('390px closeout checks the exact saved invoice after unrelated financial evidence',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const id=randomUUID(),jobId=randomUUID(),quoteAt='2026-12-13T04:30:00.000Z',invoiceAt='2026-12-13T05:00:00.000Z';
  const quote={id,jobId,quoteReference:'Synthetic existing quote',quoteCents:10001,quoteAt,
    invoiceReference:null,invoiceCents:null,invoiceAt:null,varianceReason:null,varianceCents:null,approvedAt:null,
    digest:'a'.repeat(64),state:'quoted'};
  const good={...quote,invoiceReference:'Synthetic exact invoice',invoiceCents:10350,invoiceAt,
    varianceReason:'Verified the extra fixture hardware.',varianceCents:349,digest:'b'.repeat(64),state:'invoice_recorded'};
  let reads=0,ready=false;
  const writes:unknown[]=[];
  await installBundle(context,({path,method,body,headers})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(path==='/work-options')return {status:200,body:{jobs:[]}};
    if(path==='')return {status:200,body:{reviews:[quote]}};
    if(path==='/'+id&&method==='GET'){
      reads++;
      return {status:200,body:{review:ready?good:quote,workAccepted:true,canReview:false}};
    }
    if(path==='/'+id+'/invoice'&&method==='PUT'){
      writes.push(body);
      return {status:200,body:{...good,jobId:randomUUID(),invoiceCents:90410,varianceCents:80409}};
    }
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('combobox',{name:'Open closeout record',exact:true}).selectOption(id);
  await page.getByLabel('Invoice reference',{exact:true}).fill('Synthetic exact invoice');
  await page.getByLabel('Invoice amount (USD)',{exact:true}).fill('103.50');
  await page.getByLabel('Variance reason',{exact:true}).fill('Verified the extra fixture hardware.');
  await page.getByRole('button',{name:'Record verified actual',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Could not verify the exact saved invoice',{timeout:3500});
  await expect(page.getByText('Exact invoice amount recorded.',{exact:true})).toHaveCount(0);
  await expect(page.getByText('$904.10',{exact:true})).toHaveCount(0);
  await expect(page.getByLabel('Invoice amount (USD)',{exact:true})).toHaveValue('103.50');
  expect(writes).toHaveLength(1);
  ready=true;
  await page.getByRole('button',{name:'Check saved invoice',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Verified the retained invoice');
  await expect(page.getByText('$103.50',{exact:true})).toBeVisible();
  await expect(page.getByText('$3.49',{exact:true})).toBeVisible();
  expect(writes).toEqual([{invoiceReference:'Synthetic exact invoice',invoiceCents:10350,varianceReason:'Verified the extra fixture hardware.'}]);
  expect(reads).toBe(3);
});

test('390px closeout recovers an exact frozen quote without a second save',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const jobId=randomUUID(),quoteReference='Synthetic reviewed quote',quoteCents=20025;
  let reviewedId='',reads=0;
  const writes:string[]=[];
  await installBundle(context,({path,method,body,headers})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(path==='/work-options')return {status:200,body:{jobs:[{id:jobId,state:'dispatched'}]}};
    if(path==='')return {status:200,body:{reviews:[]}};
    if(method==='PUT'){
      writes.push(path);
      expect(body).toEqual({jobId,quoteReference,quoteCents});
      reviewedId=path.slice(1);return {status:0,abort:true};
    }
    if(path==='/'+reviewedId&&method==='GET'){
      reads++;
      return {status:200,body:{review:{id:reviewedId,jobId,quoteReference,quoteCents,quoteAt:'2026-12-13T04:30:00.000Z',
        invoiceReference:null,invoiceCents:null,invoiceAt:null,varianceReason:null,varianceCents:null,approvedAt:null,
        state:'quoted',digest:'c'.repeat(64)},workAccepted:false,canReview:false}};
    }
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('combobox',{name:'Existing work assignment',exact:true}).selectOption(jobId);
  await page.getByLabel('Quote reference',{exact:true}).fill(quoteReference);
  await page.getByLabel('Quote amount (USD)',{exact:true}).fill('200.25');
  await page.getByRole('button',{name:'Save verified quote',exact:true}).click();
  await expect(page.getByRole('status')).toHaveText('Verified the retained quote.');
  await expect(page.getByText('$200.25',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Record verified actual',exact:true})).toHaveCount(0);
  expect(writes).toEqual(['/'+reviewedId]);expect(reads).toBe(1);
});

test('390px HOA manager finds the exact closeout reference without losing an open invoice draft',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const wanted={id:'610df61b-1b18-4c09-90d5-554412345678',jobId:'e35c0ec0-4df6-4999-ae38-33e3a9d62dc2',
    quoteReference:'QUOTE-170',quoteCents:10001,quoteAt:'2026-12-18T08:00:00.000Z',invoiceReference:null,invoiceCents:null,
    invoiceAt:null,varianceCents:null,varianceReason:null,approvedAt:null,digest:'a'.repeat(64),state:'quoted'};
  const duplicate={...wanted,id:'710df61b-1b18-4c09-90d5-554412345679',jobId:'d35c0ec0-4df6-4999-ae38-33e3a9d62dc3',
    state:'invoice_recorded',invoiceReference:'INV-170',invoiceCents:10001,varianceCents:0};
  const decoy={...duplicate,id:'810df61b-1b18-4c09-90d5-554412345680',jobId:'c35c0ec0-4df6-4999-ae38-33e3a9d62dc4',
    quoteReference:'QUOTE-1700',invoiceReference:'INV-1700'};
  const calls:string[]=[];
  await installBundle(context,({path,method,headers})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    calls.push(method+':'+path);
    if(path==='/work-options')return {status:200,body:{jobs:[]}};
    if(path==='')return {status:200,body:{reviews:[wanted,duplicate,decoy]}};
    if(path==='/'+wanted.id)return {status:200,body:{review:wanted,workAccepted:true,canReview:false}};
    return {status:404};
  });
  await openFixture(page);
  const lookup=page.getByRole('searchbox',{name:'Find closeout reference'});
  const selector=page.getByRole('combobox',{name:'Open closeout record',exact:true});
  await lookup.fill('quote-170');
  await expect(selector.getByRole('option',{name:/QUOTE-170 ·/})).toHaveCount(2);
  await expect(selector.getByRole('option',{name:/QUOTE-1700/})).toHaveCount(0);
  await expect(selector.getByRole('option',{name:/Work d62dc2/})).toHaveCount(1);
  await lookup.fill(wanted.jobId.toUpperCase());
  await expect(selector.getByRole('option',{name:/QUOTE-/})).toHaveCount(1);
  expect(calls.sort()).toEqual(['GET:','GET:/work-options']);
  await selector.selectOption(wanted.id);
  await page.getByLabel('Invoice amount (USD)',{exact:true}).fill('109.93');
  await lookup.fill('inv-170');
  await expect(selector.getByRole('option',{name:/QUOTE-/})).toHaveCount(2);
  await expect(page.getByText('The open closeout stays visible.')).toBeVisible();
  await expect(selector).toHaveValue(wanted.id);
  await expect(page.getByLabel('Invoice amount (USD)',{exact:true})).toHaveValue('109.93');
  await lookup.fill('unknown');
  await expect(page.getByText('No loaded closeouts match your filters.')).toBeVisible();
  await expect(selector).toHaveValue(wanted.id);
  expect(calls.sort()).toEqual(['GET:','GET:/'+wanted.id,'GET:/work-options']);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});


test('390px manager independently records selected vendor comparisons as one nonposting batch',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const rows=[1,2].map(n=>({id:randomUUID(),jobId:randomUUID(),quoteReference:'Batch Q'+n,invoiceReference:'Batch I'+n,
    quoteCents:10000,invoiceCents:10500,varianceCents:500,varianceReason:'Recorded fixture scope change '+n,
    quoteAt:'2026-12-13T02:00:00.000Z',invoiceAt:'2026-12-13T03:00:00.000Z',approvedAt:null as string|null,
    digest:String(n).repeat(64),state:'invoice_recorded'}));
  let writes=0;
  await installBundle(context,({path,method,body})=>{
    if(path==='/work-options')return {status:200,body:{jobs:[]}};
    if(path==='')return {status:200,body:{reviews:rows}};
    if(path==='/confirm-batch'&&method==='PUT'){
      expect(body).toEqual({entries:rows.map(r=>({id:r.id,digest:r.digest})),internalOnlyConfirmed:true});writes++;
      rows.forEach(r=>{r.state='reviewed';r.approvedAt='2026-12-13T04:00:00.000Z';});return {status:0,abort:true};
    }
    const row=rows.find(r=>'/'+r.id===path);
    return row?{status:200,body:{review:row,workAccepted:true,canReview:row.state==='invoice_recorded'}}:{status:404};
  });
  await openFixture(page);
  await page.getByLabel(/Include Batch Q1/).check();await page.getByLabel(/Include Batch Q2/).check();
  await page.getByRole('button',{name:'Load exact closeout comparisons'}).click();
  await expect(page.getByText('Recorded fixture scope change 1')).toBeVisible();
  await expect(page.getByRole('button',{name:'Record all selected internal reviews'})).toBeDisabled();
  await page.getByLabel('Independently verified Batch I1').check();await page.getByLabel('Independently verified Batch I2').check();
  await page.getByRole('button',{name:'Record all selected internal reviews'}).click();
  await page.getByRole('button',{name:'Check current exact closeout reviews without writing'}).click();
  await expect(page.getByText(/All exact records currently show internal review/)).toBeVisible();expect(writes).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});
