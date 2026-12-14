import { expect, test, type BrowserContext } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:48017';
const planId=randomUUID();
const root='/api/modules/hoa-property-management/ownership-evidence-delta/'+planId;
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyOwnershipEvidenceDelta from './PropertyOwnershipEvidenceDelta';
      createRoot(document.getElementById('root')!).render(<PropertyOwnershipEvidenceDelta tenantId={${JSON.stringify(tenantId)}} unitId={${JSON.stringify(planId)}}/>);`,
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


test('390px shows dated designation receipts without suggesting occupancy',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const first={id:randomUUID(),effectiveOn:'2025-01-01',untilOnExclusive:'2025-07-01'}, second={id:randomUUID(),effectiveOn:'2025-07-01',untilOnExclusive:null};
 await installBundle(context,({path,method})=>{
  expect(method).toBe('GET');expect(path).toBe('?from=2025-06-30&through=2025-07-01');
  return {status:200,body:{from:'2025-06-30',through:'2025-07-01',designation:{status:'designation-changed',
    before:first,after:second,changes:[second]},occupancy:{status:'unresolved-no-trusted-dated-source'}}};
 });
 await page.goto(origin+'/portal');
 await page.getByLabel('Compare from (UTC)').fill('2025-06-30');
 await page.getByLabel('Compare through (UTC)').fill('2025-07-01');
 await page.getByRole('button',{name:'Compare this unit'}).click();
 await expect(page.getByText('Designation changed',{exact:true})).toBeVisible();
 await expect(page.getByText(/Occupancy changes are unresolved/)).toBeVisible();
 await expect(page.getByText('Ending receipt: '+second.id)).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
