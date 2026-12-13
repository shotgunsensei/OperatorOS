import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:48005';
const planId=randomUUID(),tenantUnit=randomUUID();
const root='/api/modules/hoa-property-management/receivable-source-review/'+planId+'/units/'+tenantUnit;
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyReceivableReview from './PropertyReceivableReview';
      createRoot(document.getElementById('root')!).render(<PropertyReceivableReview tenantId={${JSON.stringify(tenantId)}} reviewId={${JSON.stringify(planId)}} unitId={${JSON.stringify(tenantUnit)}}/>);`,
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
  page.on('response',response=>{if(response.url()===origin+root)access=true;});
  await page.goto(origin+'/portal');
  await expect.poll(()=>access||errors.length>0,{message:'Ownership fixture never fetched access or surfaced a runtime error'}).toBe(true);
  expect(errors,'Preventive fixture runtime errors').toEqual([]);
}



test('390px historical source review records evidence without becoming a balance',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const source={reviewDigest:'a'.repeat(64),effectiveOn:'2025-08-01',cents:4267};
 const withholding=['No verified opening figure','No signed collection or refund coverage','No balance or amount due available'];
 let record:null|Record<string,unknown>=null;
 await installBundle(context,({path,method,body})=>{
  if(path===''&&method==='GET')return {status:200,body:{source,attestation:record,sourceCurrent:true,canReview:false,projection:'unresolved',withholding}};
  if(path.startsWith('/entries/')&&method==='PUT'){
   expect(body).toEqual({reviewDigest:source.reviewDigest,referenceToken:'REF-FIXTURE11',enteredCents:4267,historicalSourceAttested:true});
   record={id:path.split('/').at(-1),referenceToken:'REF-FIXTURE11',cents:4267,receiptHash:'b'.repeat(64),reviewHash:null};
   return {status:201,body:record};
  }
  return {status:404};
 });
 await openFixture(page);
 await page.getByLabel('Internal opaque reference').fill('REF-FIXTURE11');
 await page.getByLabel('Cents recorded in the historical source').fill('4267');
 await page.getByRole('checkbox',{name:/I checked separately retained/}).check();
 await page.getByRole('button',{name:'Record source attestation'}).click();
 await expect(page.getByRole('status')).toHaveText('Historical source attestation recorded. No balance available.');
 await expect(page.getByText('No signed collection or refund coverage')).toBeVisible();
 await expect(page.getByRole('button',{name:'Record independent review'})).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
