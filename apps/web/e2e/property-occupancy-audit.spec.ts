import { expect, test, type BrowserContext } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:48009';
const planId=randomUUID();
const root='/api/modules/hoa-property-management/occupancy-audit/'+planId;
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyOccupancyAudit from './PropertyOccupancyAudit';
      createRoot(document.getElementById('root')!).render(<PropertyOccupancyAudit tenantId={${JSON.stringify(tenantId)}} unitId={${JSON.stringify(planId)}}/>);`,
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

test('390px exact unit audit displays current portal grant separately from unresolved occupancy',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 let permit=true;
 await installBundle(context,({path,method,headers})=>{
  expect(path).toBe('?asOf=2025-01-01');expect(method).toBe('GET');expect(headers['x-tenant-id']).toBe(tenantId);
  if(!permit)return {status:403};
  return {status:200,body:{unit:{id:planId,label:'Synthetic Court · Unit 7'},asOf:'2025-01-01',
    occupancy:{state:'unresolved',reason:'Dated same-unit occupancy records are not available.'},
    currentPortalGrants:{state:'access-evidence-only',observedAt:'2026-12-13T08:00:00Z',
      rows:[{label:'Fictional portal account',grantStateChangedAt:'2026-12-13T07:00:00Z',evidence:'undated-portal-access-only'}]}}};
 });
 await page.goto(origin+'/portal');
 await page.getByLabel('Occupancy as of (UTC)').fill('2025-01-01');
 await page.getByRole('button',{name:'Review exact unit evidence'}).click();
 await expect(page.getByRole('heading',{name:/occupancy unresolved as of 2025-01-01/})).toBeVisible();
 await expect(page.getByText(/Fictional portal account: portal grant last changed/)).toBeVisible();
 await expect(page.getByText(/Not an occupancy date/)).toBeVisible();
 permit=false;
 await page.getByRole('button',{name:'Review exact unit evidence'}).click();
 await expect(page.getByRole('alert')).toHaveText('This exact unit audit is unavailable.');
 await expect(page.getByText(/Fictional portal account/)).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
