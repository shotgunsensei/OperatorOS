import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:48007';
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
    const result=fixture({path:url.pathname.slice(root.length),method:req.method(),headers:req.headers(),body});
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



test('390px approved assessment selects one labelled frozen unit; denial drops the prior pane and affordance',async({context,page})=>{
 await page.setViewportSize({width:390,height:844});
 const a=randomUUID(),b=randomUUID(),other=randomUUID(),review=randomUUID();
 let gate=false,secondUnitStatus=404,secondUnitCode='HOA_RECEIVABLE_REVIEW_NOT_FOUND',selectedCalls:string[]=[];
 const snapshot={id:review,label:'Synthetic board review',effectiveOn:'2025-08-01',centsPerUnit:4267,totalCents:8534,
  units:[{unitId:a,ownershipReceiptId:randomUUID()},{unitId:b,ownershipReceiptId:randomUUID()}],
  state:'approved',reviewDigest:'a'.repeat(64),createdAt:'2025-08-01T12:00:00Z',approvedAt:'2025-08-01T13:00:00Z'};
 await installBundle(context,({path,method})=>{
  if(path==='/assessment-reviews/routing-options')return {status:200,body:{units:[
    {id:a,name:'East Court · Unit 1'},{id:b,name:'East Court · Unit 2'},{id:other,name:'Unreviewed unit'}]}};
  if(path==='/assessment-reviews/'+review)return {status:200,body:{...snapshot,...(gate?{receivableSourceReviewAvailable:true}:{})}};
  if(path.startsWith('/receivable-source-review/')){
   expect(method).toBe('GET');
   selectedCalls.push(path);
   if(path.endsWith('/'+b))return {status:secondUnitStatus,body:{code:secondUnitCode}};
   return {status:200,body:{source:null,attestation:{id:randomUUID(),referenceToken:'REF-FIRSTUNIT',cents:4267,receiptHash:'b'.repeat(64),reviewHash:'c'.repeat(64)},
    sourceCurrent:false,canReview:false,projection:'unresolved',withholding:['No balance or amount due available']}};
  }
  return {status:404};
 });
 async function openReview(){
  await page.getByText('Open a saved review',{exact:true}).click();
  await page.getByLabel('Review reference',{exact:true}).fill(review);
  await page.getByRole('button',{name:'Load saved review'}).click();
  await expect(page.getByRole('heading',{name:'Synthetic board review'})).toBeVisible();
 }
 await openFixture(page);
 await openReview();
 const selector=page.getByRole('combobox',{name:'Unit for historical source review'});
 await expect(selector).toHaveCount(0);
 expect(selectedCalls).toEqual([]);
 gate=true;
 await page.reload();
 await openReview();
 await expect(selector).toBeVisible();
 await expect(selector.locator('option')).toHaveCount(3);
 await expect(selector.getByRole('option',{name:/Unreviewed unit/})).toHaveCount(0);
 expect(selectedCalls).toEqual([]);
 await selector.selectOption(a);
 await expect(page.getByText(/REF-FIRSTUNIT/)).toBeVisible();
 expect(selectedCalls).toEqual(['/receivable-source-review/'+review+'/units/'+a]);
 await selector.selectOption(b);
 await expect(page.getByText(/REF-FIRSTUNIT/)).toHaveCount(0);
 await expect(page.getByRole('status')).toHaveText('That exact historical source is unavailable. Choose another unit to review.');
 await expect(selector).toBeVisible();
 await expect(selector).toHaveValue('');
 expect(selectedCalls).toEqual(['/receivable-source-review/'+review+'/units/'+a,'/receivable-source-review/'+review+'/units/'+b]);
 await selector.selectOption(a);
 await expect(page.getByText(/REF-FIRSTUNIT/)).toBeVisible();
 await expect(page.getByRole('status').filter({hasText:'That exact historical source is unavailable'})).toHaveCount(0);
 secondUnitCode='NOT_FOUND';
 await selector.selectOption(b);
 await expect(page.getByText(/REF-FIRSTUNIT/)).toHaveCount(0);
 await expect(selector).toHaveCount(0);
 await expect(page.getByText(/That exact historical source is unavailable/)).toHaveCount(0);
 secondUnitStatus=403;
 secondUnitCode='HOA_RECEIVABLE_REVIEW_NOT_FOUND'; // The body code is never enough without exact 404.
 await page.reload();
 await openReview();
 await selector.selectOption(a);
 await expect(page.getByText(/REF-FIRSTUNIT/)).toBeVisible();
 await selector.selectOption(b);
 await expect(page.getByText(/REF-FIRSTUNIT/)).toHaveCount(0);
 await expect(selector).toHaveCount(0);
 expect(selectedCalls.map(path=>path.split('/').at(-1))).toEqual([a,b,a,b,a,b]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
