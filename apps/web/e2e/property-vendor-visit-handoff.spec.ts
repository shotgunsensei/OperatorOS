import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47998';
const jobId=randomUUID();
const root='/api/modules/hoa-property-management/vendor-visit-handoff';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyVendorVisitHandoff from './PropertyVendorVisitHandoff';
      createRoot(document.getElementById('root')!).render(<PropertyVendorVisitHandoff tenantId={${JSON.stringify(tenantId)}}/>);`,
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



test('390px manager sees exact missing time fields and records a hold without booking',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const offerHash='a'.repeat(64);
 const hold={jobId,offerHash,holdHash:'b'.repeat(64),heldAt:'2026-12-13T07:00:00Z'};
 let saved=false;
 await installBundle(context,({path,method,body,headers})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(path===''&&method==='GET')return {status:200,body:{
    jobs:[{jobId,offerHash,missing:['verified-property-timezone','local-start-and-end'],hold:saved?hold:null}],history:saved?[hold]:[]}};
  if(path==='/'+jobId+'/hold'&&method==='PUT'){
    expect(body).toEqual({offerHash,internalHoldConfirmed:true});saved=true;return {status:201,body:hold};
  }
  return {status:404};
 });
 await openFixture(page);
 await expect(page.getByText('Verified property time zone missing')).toBeVisible();
 await expect(page.getByText('Local start and end missing')).toBeVisible();
 await page.getByRole('button',{name:'Record internal scheduling hold'}).click();
 await expect(page.getByRole('status')).toHaveText('Internal hold recorded. No visit booked.');
 await page.reload();
 await expect(page.getByText('Internal hold recorded for this offer.')).toBeVisible();
 await expect(page.getByRole('button',{name:'Record internal scheduling hold'})).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
