import { expect, test, type BrowserContext } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:48019';
const planId=randomUUID();
const root='/api/modules/hoa-property-management/board-close-bundle/'+planId+'/revisions/2';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyBoardCloseBundle from './PropertyBoardCloseBundle';
      createRoot(document.getElementById('root')!).render(<PropertyBoardCloseBundle tenantId={${JSON.stringify(tenantId)}} meetingId={${JSON.stringify(planId)}} revision={2} digest={${JSON.stringify('a'.repeat(64))}}/>);`,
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


test('390px exact signed audit distinguishes action acknowledgment from completion',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 let reads=0;
 await installBundle(context,({path,method})=>{
  expect(method).toBe('GET');expect(path).toBe('?digest='+'a'.repeat(64));
  reads++;
  return {status:200,body:{signedStatus:'historical-signed-version',revision:reads===1?3:2,sourceDigest:(reads===2?'c':'a').repeat(64),
   internalAuditOnly:true,noCompletionOrLegalCertification:true,bundleFingerprint:'b'.repeat(64),
   items:[{ordinal:1,decision:'recorded',followthrough:'acknowledged-not-verified-complete',dueOn:reads===3?'2026-02-29':'2028-02-29'},
    {ordinal:2,decision:'deferred',followthrough:'no-signed-action'}]}};
 });
 await page.goto(origin+'/portal');
 const review=page.getByRole('button',{name:'Review signed version and actions'});
 // Reject wrong revision, wrong digest, and a non-leap February 29.
 for(let attempt=0;attempt<3;attempt++){
  await review.click();
  await expect(page.getByRole('alert')).toContainText('The exact signed version');
  await expect(page.getByText('Audit reference:',{exact:false})).toHaveCount(0);
  await expect(page.getByText(/Acknowledged; completion not verified/)).toHaveCount(0);
  await expect(page.getByText(/2026-02-29/)).toHaveCount(0);
 }
 await review.click();
 await expect(page.getByText(/Historical signed version/)).toBeVisible();
 await expect(page.getByText(/Acknowledged; completion not verified/)).toBeVisible();
 await expect(page.getByText(/No action in signed minutes/)).toBeVisible();
 await expect(page.getByText(/2028-02-29/)).toBeVisible();
 expect(reads).toBe(4);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
