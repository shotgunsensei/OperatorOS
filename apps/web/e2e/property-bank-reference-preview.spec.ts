import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:48015';
const planId=randomUUID();
const root='/api/modules/hoa-property-management';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import AuthProvider from '../AuthProvider';
      import PropertyAssessmentReviewDesk from './PropertyAssessmentReviewDesk';
      createRoot(document.getElementById('root')!).render(<AuthProvider><PropertyAssessmentReviewDesk tenantId={${JSON.stringify(tenantId)}}/></AuthProvider>);`,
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
      '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Private property portal</title><link rel="stylesheet" href="/portal.css"></head><body><div id="root"></div><script src="/portal.js"></script></body></html>'});
    if(url.pathname==='/portal.js')return route.fulfill({contentType:'application/javascript',body:javascript.text});
    if(url.pathname==='/portal.css')return route.fulfill({contentType:'text/css',body:stylesheet?.text??''});
    if(url.pathname==='/api/auth/me')return route.fulfill({status:200,json:{user:{id:tenantId,email:'synthetic@example.test',role:'user',currentTenantId:tenantId}}});
    if(url.pathname!==root&&!url.pathname.startsWith(root+'/'))return route.fulfill({status:404});
    const body=req.postData()?req.postDataJSON():null;
    const result=fixture({path:url.pathname.slice(root.length)+url.search,method:req.method(),headers:req.headers(),body});
    if(result.abort)return route.abort('failed');
    return route.fulfill({status:result.status,json:result.body??{},headers:{'cache-control':'no-store'}});
  });
}

async function openFixture(page:Page) {
  const errors:string[]=[];
  let access=false;
  page.on('pageerror',error=>errors.push(error.message));
  page.on('response',response=>{if(response.url()===origin+root+'/assessment-reviews/routing-options')access=true;});
  await page.goto(origin+'/portal');
  await expect.poll(()=>access||errors.length>0,{message:'Ownership fixture never fetched access or surfaced a runtime error'}).toBe(true);
  expect(errors,'Preventive fixture runtime errors').toEqual([]);
}





async function checkPreviewReceipt(context:BrowserContext,page:Page,receipt:'exact'|'wrong-scope'){
 await page.setViewportSize({width:390,height:844});
 const unit=randomUUID(),review=randomUUID(),exact='/assessment-reference-preview/'+review+'/units/'+unit;
 const snapshot={id:review,label:'Synthetic approved assessment',effectiveOn:'2025-08-01',centsPerUnit:4267,totalCents:4267,
  units:[{unitId:unit,ownershipReceiptId:randomUUID()}],state:'approved',reviewDigest:'a'.repeat(64),
  createdAt:'2025-08-01T12:00:00Z',approvedAt:'2025-08-01T13:00:00Z',receivableSourceReviewAvailable:true};
 const csv='HOA-REVIEW-REFERENCES-V1\nreference_token,occurred_on,debit_cents,credit_cents\nREF-FIXTURE11,2025-08-01,,4267\nREF-FIXTURE12,2025-08-02,3910,';
 let requests=0;
 await installBundle(context,({path,method,body})=>{
  if(path==='/assessment-reviews/routing-options')return {status:200,body:{units:[{id:unit,name:'Synthetic Court · Unit 3'}]}};
  if(path==='/assessment-reviews/'+review)return {status:200,body:snapshot};
  if(path==='/receivable-source-review/'+review+'/units/'+unit)return {status:200,body:{
    source:{reviewDigest:snapshot.reviewDigest,effectiveOn:snapshot.effectiveOn,cents:4267},sourceCurrent:true,canReview:false,
    attestation:{id:randomUUID(),referenceToken:'REF-FIXTURE11',cents:4267,receiptHash:'c'.repeat(64),reviewHash:'d'.repeat(64)},
    projection:'unresolved',withholding:[],bankReferencePreviewAvailable:true}};
  if(path===exact){
   requests++;expect(method).toBe('POST');expect(body).toEqual({referenceCsv:csv,internalReferencesOnlyConfirmed:true});
   return {status:200,body:{comparisonScope:receipt==='exact'?'one-internal-assessment-unit':'all-units',referenceOnly:true,noVerifiedBankTransaction:true,noPostingApplied:true,rows:[{ordinal:1,occurredOn:'2025-08-01',direction:'credit',cents:4267,reason:'known-internal-reference-only'},
    {ordinal:2,occurredOn:'2025-08-02',direction:'debit',cents:3910,reason:'unmatched-in-selected-review'}]}};
  }
  return {status:404};
 });
 await openFixture(page);
 await page.getByText('Open a saved review',{exact:true}).click();
 await page.getByLabel('Review reference',{exact:true}).fill(review);
 await page.getByRole('button',{name:'Load saved review'}).click();
 const scope=page.getByRole('combobox',{name:'Unit for historical source review'});
 await scope.selectOption(unit);
 const field=page.getByLabel('Internal reference rows (CSV)');
 await field.fill(csv);
 await page.getByRole('checkbox',{name:'I removed all bank, account and third-party details.'}).check();
 await page.getByRole('button',{name:'Compare internal references'}).click();
 if(receipt==='exact'){
  const rows=page.getByRole('list',{name:'Reference preview rows'});
  await expect(rows.getByText(/Known internal reference only/)).toBeVisible();
  await page.getByRole('checkbox',{name:'Show only rows needing review'}).check();
  await expect(rows.getByRole('listitem')).toHaveCount(1);
  await expect(rows).toContainText('Row 2:');
  const [download]=await Promise.all([page.waitForEvent('download'),
    page.getByRole('button',{name:'Download redacted review checklist'}).click()]);
  expect(download.suggestedFilename()).toBe('hoa-reference-review-checklist.csv');
  const stream=await download.createReadStream();
  expect(stream).not.toBeNull();
  const chunks:Buffer[]=[];
  for await(const chunk of stream!)chunks.push(Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk));
  expect(Buffer.concat(chunks).toString('utf8')).toBe('input_row,review_reason\r\n2,"Unmatched in this selected assessment"\r\n');
 }else{
  await expect(page.getByRole('alert')).toContainText('This scoped comparison is unavailable.',{timeout:2200});
  await expect(page.getByRole('list',{name:'Reference preview rows'})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Download redacted review checklist'})).toHaveCount(0);
 }
 await expect(field).toHaveValue('');
 expect(requests).toBe(1);
 await scope.selectOption('');
 await expect(page.getByRole('heading',{name:'Internal reference comparison preview'})).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
}

test('390px checks sanitized references in one private selected assessment and clears input',async({context,page})=>{
 await checkPreviewReceipt(context,page,'exact');
});

test('390px withholds HOA reference preview rows for the wrong assessment scope',async({context,page})=>{
 await checkPreviewReceipt(context,page,'wrong-scope');
});
