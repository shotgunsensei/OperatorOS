import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47994';
const planId=randomUUID();
const root='/api/modules/hoa-property-management/preventive-maintenance/'+planId+'/missed-exceptions';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyPreventiveExceptions from './PropertyPreventiveExceptions';
      createRoot(document.getElementById('root')!).render(<PropertyPreventiveExceptions tenantId={${JSON.stringify(tenantId)}} planId={${JSON.stringify(planId)}}/>);`,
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


test('390px manager records an internal follow-up without replacing original due date',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 let saved=false;
 const receipt={originalDue:'2026-02-10',reviewDue:'2026-02-14',reason:'Review the delayed courtyard gate inspection.',recordedAt:'2026-02-12T13:00:00Z'};
 await installBundle(context,({path,method,headers,body})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(path===''&&method==='GET')return {status:200,body:{currentDue:receipt.originalDue,today:'2026-02-12',exceptions:saved?[receipt]:[]}};
  if(path==='/2026-02-10'&&method==='PUT'){
   expect(body).toEqual({reviewDue:receipt.reviewDue,reason:receipt.reason});saved=true;
   return {status:201,body:receipt};
  }
  return {status:404};
 });
 await openFixture(page);
 await page.getByLabel('Internal follow-up due date').fill(receipt.reviewDue);
 await page.getByLabel('Reason for missed inspection').fill(receipt.reason);
 await page.getByRole('button',{name:'Record internal follow-up'}).click();
 await expect(page.getByRole('status')).toHaveText('Internal review recorded for 2026-02-14.');
 await page.reload();
 await expect(page.getByText('Current inspection due: 2026-02-10 (UTC)')).toBeVisible();
 await expect(page.getByText(/internal follow-up 2026-02-14/)).toBeVisible();
 await expect(page.getByRole('button',{name:'Record internal follow-up'})).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
