import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:48013';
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




test('390px selects a frozen unit and qualified named association policy without opaque inputs',async({context,page})=>{
 await page.setViewportSize({width:390,height:844});
 const unit=randomUUID(),review=randomUUID(),policyId=randomUUID(),policyDigest='b'.repeat(64);
 const exact='/assessment-aging-review/'+review+'/units/'+unit;
 const snapshot={id:review,label:'Synthetic approved assessment',effectiveOn:'2025-08-01',centsPerUnit:4267,totalCents:4267,
  units:[{unitId:unit,ownershipReceiptId:randomUUID()}],state:'approved',reviewDigest:'a'.repeat(64),
  createdAt:'2025-08-01T12:00:00Z',approvedAt:'2025-08-01T13:00:00Z',receivableSourceReviewAvailable:true};
 let active=false,choicesCalls=0,worksheetCalls=0;
 await installBundle(context,({path,method})=>{
  expect(method).toBe('GET');
  if(path==='/assessment-reviews/routing-options')return {status:200,body:{units:[{id:unit,name:'Synthetic Court · Unit 3'}],agingAssessments:[{id:review,label:snapshot.label,effectiveOn:snapshot.effectiveOn}]}};
  if(path==='/assessment-reviews/'+review)return {status:200,body:snapshot};
  if(path==='/receivable-source-review/'+review+'/units/'+unit)return {status:200,body:{
    source:{reviewDigest:snapshot.reviewDigest,effectiveOn:snapshot.effectiveOn,cents:4267},sourceCurrent:true,canReview:false,
    attestation:{id:randomUUID(),referenceToken:'REF-FIXTURE11',cents:4267,receiptHash:'c'.repeat(64),reviewHash:'d'.repeat(64)},
    projection:'unresolved',withholding:[],...(active?{agingWorksheetAvailable:true}:{})}};
  if(path===exact+'?mode=choices'){
   choicesCalls++;
   return {status:200,body:{currentEvidence:true,policies:[{id:policyId,title:'Board aging review cutoff',digest:policyDigest,
     revision:2,cutoffDays:30,indexedOn:'2026-11-01'}]}};
  }
  if(path===exact+'?asOf=2026-12-13&policyDocumentId='+policyId+'&policyDigest='+policyDigest)
   return {status:200,body:{asOf:++worksheetCalls===1?'2026-12-12':'2026-12-13',
     policy:{digest:worksheetCalls===2?'e'.repeat(64):policyDigest,revision:2,cutoffDays:30},
     position:'unresolved',reviewOnly:true,noBalanceOrRecipientDetermined:true,
     assessmentEvidence:{effectiveOn:'2026-12-01',sourceCents:4267,ageDays:12,cutoffBand:'before-reference-cutoff',reviewHash:'d'.repeat(64)},
     evidenceCoverage:{unresolved:'No certified opening',partial:'No signed partial evidence',returned:'No signed returns',waived:'No signed waivers'}}};
  return {status:404};
 });
 async function open(){
  await page.getByRole('combobox',{name:'Approved assessments with reviewed source evidence'}).selectOption(review);
  await page.getByRole('combobox',{name:'Unit for historical source review'}).selectOption(unit);
  await expect(page.getByText(/REF-FIXTURE11/)).toBeVisible();
 }
 await openFixture(page);await open();
 const picker=page.getByRole('combobox',{name:'Current indexed association policy'});
 await expect(picker).toHaveCount(0);expect(choicesCalls).toBe(0);
 active=true;await page.reload();await open();
 await picker.selectOption({label:'Board aging review cutoff · revision 2 · 30 days'});
 await page.getByLabel('Worksheet as-of date (UTC)').fill('2026-12-13');
 const show=page.getByRole('button',{name:'Review one assessment source'});
 const worksheet=page.getByRole('region',{name:'Internal assessment evidence aging review'});
 for(let attempt=0;attempt<2;attempt++){
  await show.click();
  await expect(worksheet.getByRole('alert')).toContainText('Could not confirm this exact worksheet');
  await expect(worksheet.getByText(/Reviewed assessment evidence/)).toHaveCount(0);
  await expect(picker).toHaveValue(policyId);
  await expect(page.getByLabel('Worksheet as-of date (UTC)')).toHaveValue('2026-12-13');
 }
 await show.click();
 await expect(worksheet.getByText('Position unresolved. No balance or recipient determined.')).toBeVisible();
 await expect(worksheet.getByText('Before the 30-day reference cutoff.',{exact:true})).toBeVisible();
 expect(worksheetCalls).toBe(3);
 await page.getByRole('combobox',{name:'Unit for historical source review'}).selectOption('');
 await expect(picker).toHaveCount(0);
 await expect(page.getByText('Position unresolved. No balance or recipient determined.')).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
