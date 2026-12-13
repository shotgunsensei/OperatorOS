import { expect, test, type BrowserContext } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:48011';
const planId=randomUUID(),unitId=randomUUID();
const root='/api/modules/hoa-property-management/assessment-aging-review/'+planId+'/units/'+unitId;
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyAgingReview from './PropertyAgingReview';
      createRoot(document.getElementById('root')!).render(<PropertyAgingReview tenantId={${JSON.stringify(tenantId)}} reviewId={${JSON.stringify(planId)}} unitId={${JSON.stringify(unitId)}}/>);`,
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
    const result=fixture({path:url.pathname.slice(root.length)+url.search,method:req.method(),headers:req.headers(),body});
    if(result.abort)return route.abort('failed');
    return route.fulfill({status:result.status,json:result.body??{},headers:{'cache-control':'no-store'}});
  });
}


test('390px scoped worksheet withholds balance and separates unknown evidence',async({context,page})=>{
 await page.setViewportSize({width:390,height:844});
 const policyDocumentId=randomUUID(),policyDigest='a'.repeat(64);
 await installBundle(context,({path,method})=>{
  expect(method).toBe('GET');
  expect(path).toBe('?asOf=2026-12-13&policyDocumentId='+policyDocumentId+'&policyDigest='+policyDigest);
  return {status:200,body:{asOf:'2026-12-13',policy:{revision:2,cutoffDays:30},position:'unresolved',assessmentEvidence:null,
    evidenceCoverage:{unresolved:'No certified opening or complete period history',partial:'No verified partial paid evidence',
      returned:'No signed return/reversal coverage',waived:'No authorized waiver evidence'}}};
 });
 await page.goto(origin+'/portal');
 await page.getByLabel('Worksheet as-of date (UTC)').fill('2026-12-13');
 await page.getByLabel('Indexed association policy reference').fill(policyDocumentId);
 await page.getByLabel('Current policy version digest').fill(policyDigest);
 await page.getByRole('button',{name:'Review one assessment source'}).click();
 await expect(page.getByText('Position unresolved. No balance or recipient determined.')).toBeVisible();
 for(const label of ['Partial','Returned','Waived'])await expect(page.getByText(label,{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
