import { expect, test, type BrowserContext } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:48021';
const planId=randomUUID(),reviewId=randomUUID();
const root='/api/modules/hoa-property-management/period-evidence-packets';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyPeriodEvidenceDesk from './PropertyPeriodEvidenceDesk';
      createRoot(document.getElementById('root')!).render(<PropertyPeriodEvidenceDesk tenantId={${JSON.stringify(tenantId)}} unitId={${JSON.stringify(planId)}} reviewId={${JSON.stringify(reviewId)}} effectiveOn="2025-08-02" isCurrent={()=>true}/>);`,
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


test('390px two distinct manager views record and review a same-unit period packet',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const vendor={id:randomUUID(),date:'2025-08-03',cents:10789,receipt:'b'.repeat(64)};
 const assessment={date:'2025-08-02',cents:4267,receipt:'a'.repeat(64)};
 let packetId:string|null=null,reviewer=false,reviewed=false;
 await installBundle(context,({path,method,body})=>{
  if(path==='/source-choices/'+planId+'/'+reviewId+'?month=2025-08'&&method==='GET')return {status:200,body:{
    assessment,sources:[vendor],packets:packetId?[{id:packetId,vendorDate:vendor.date,vendorCents:vendor.cents,
     reviewedAt:reviewed?'2026-12-13T09:00:00Z':null}]:[]}};
  if(method==='PUT'&&path.startsWith('/'+planId+'/')&&!path.endsWith('/review')){
   expect(reviewer).toBe(false);expect(body).toEqual({month:'2025-08',assessmentId:reviewId,vendorEvidenceId:vendor.id,
     assessmentSeal:assessment.receipt,vendorSeal:vendor.receipt,limitedEvidenceConfirmed:true});
   packetId=path.split('/').at(-1)!;return {status:201,body:{id:packetId}};
  }
  if(method==='GET'&&path==='/'+planId+'/'+packetId)return {status:200,body:{id:packetId,evidence:{assessment,vendor},
    proposalHash:'c'.repeat(64),reviewHash:reviewed?'d'.repeat(64):null,sourceCurrent:true,canReview:reviewer&&!reviewed}};
  if(method==='PUT'&&path==='/'+planId+'/'+packetId+'/review'){
    expect(reviewer).toBe(true);expect(body).toEqual({proposalHash:'c'.repeat(64),independentScopeConfirmed:true});
    reviewed=true;return {status:200,body:{id:packetId,reviewHash:'d'.repeat(64)}};
  }
  return {status:404};
 });
 await page.goto(origin+'/portal');
 await page.getByRole('button',{name:'Find verified sources for this unit'}).click();
 await page.getByRole('combobox',{name:'Verified same-unit vendor reference'}).selectOption(vendor.id);
 await page.getByRole('checkbox',{name:/Freeze these two references only/}).check();
 await page.getByRole('button',{name:'Record limited evidence packet'}).click();
 await expect(page.getByRole('status')).toHaveText('Evidence packet recorded. An independent manager must review it.');
 await expect(page.getByRole('button',{name:'Review exact evidence packet'})).toHaveCount(0);
 reviewer=true;await page.reload();
 await page.getByRole('button',{name:'Find verified sources for this unit'}).click();
 await page.getByRole('combobox',{name:'Open existing packet'}).selectOption(packetId!);
 await page.getByRole('checkbox',{name:/I verified both frozen references/}).check();
 await page.getByRole('button',{name:'Review exact evidence packet'}).click();
 await expect(page.getByRole('status')).toHaveText('Independent evidence review recorded. No period was closed.');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
