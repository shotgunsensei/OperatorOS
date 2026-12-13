import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47991';
const root='/api/modules/hoa-property-management/synthetic-reconciliation';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertySyntheticReconciliation from './PropertySyntheticReconciliation';
      createRoot(document.getElementById('root')!).render(<PropertySyntheticReconciliation tenantId={${JSON.stringify(tenantId)}}/>);`,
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
      '<!doctype html><html lang="en"><head><title>Private property portal</title><link rel="stylesheet" href="/portal.css"></head><body><div id="root"></div><script src="/portal.js"></script></body></html>'});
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

test('390px synthetic one-row comparison retains a one-cent date exception without settlement',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const evidence={intakeId:randomUUID(),evidenceId:randomUUID(),unitId:randomUUID(),ownerReceiptId:randomUUID(),evidenceCents:4250,
    evidenceOn:'2026-02-11',sourceDigest:'a'.repeat(64)};
  let state:Record<string,unknown>|null=null;
  let independent=false;
  await installBundle(context,({path,method,body})=>{
    if(path===''&&method==='GET')return {status:200,body:{candidates:state?[]:[evidence],comparisons:state?[state]:[]}};
    if(method==='PUT'&&/^\/[^/]+$/.test(path)){
      expect(body).toEqual({intakeId:evidence.intakeId,evidenceId:evidence.evidenceId,sourceDigest:evidence.sourceDigest,rowToken:'FIXTURE-ROW-A01',
        rowCents:4249,rowOn:'2026-02-12',syntheticOnlyConfirmed:true});
      state={...(body as Record<string,unknown>),id:path.slice(1),unitId:evidence.unitId,ownerReceiptId:evidence.ownerReceiptId,
        evidenceCents:4250,evidenceOn:'2026-02-11',differenceCents:-1,dateMatches:false,digest:'b'.repeat(64),
        noSettlement:true,outcome:null,acknowledgmentHash:null,reason:null};
      return {status:201,body:state};
    }
    if(method==='PUT'&&path.endsWith('/acknowledge')&&state){
      expect(independent).toBe(true);
      expect(body).toEqual({digest:'b'.repeat(64),outcome:'exception',reason:'Retained the fictional cent and day difference.',syntheticOnlyConfirmed:true});
      state={...state,outcome:'exception',acknowledgmentHash:'c'.repeat(64),reason:'Retained the fictional cent and day difference.'};
      return {status:200,body:state};
    }
    if(method==='GET'&&state&&path==='/'+state.id)return {status:200,body:{comparison:state,sourceCurrent:true,canAcknowledge:independent&&!state.outcome}};
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('combobox',{name:'Sealed non-payment owner evidence',exact:true}).selectOption(evidence.evidenceId);
  await page.getByLabel('No-PII fixture row code',{exact:true}).fill('FIXTURE-ROW-A01');
  await page.getByLabel('Fixture amount (USD)',{exact:true}).fill('42.49');
  await page.getByLabel('Historical fixture row date',{exact:true}).fill('2026-02-12');
  await page.getByRole('checkbox',{name:/I entered one fictional row/}).check();
  await page.getByRole('button',{name:'Compare exact synthetic row',exact:true}).click();
  await expect(page.getByText('Difference (fixture minus evidence): -$0.01 (-1 cents)',{exact:true})).toBeVisible();
  await expect(page.getByText('Dates do not match.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Acknowledge retained exception',exact:true})).toHaveCount(0);
  independent=true;
  await page.reload();
  await page.getByRole('combobox',{name:'Open saved row comparison',exact:true}).selectOption({label:'FIXTURE-ROW-A01'});
  await page.getByLabel('Exception reason',{exact:true}).fill('Retained the fictional cent and day difference.');
  await page.getByRole('checkbox',{name:/I independently reviewed this exact synthetic comparison/}).check();
  await page.getByRole('button',{name:'Acknowledge retained exception',exact:true}).click();
  await expect(page.getByText(/Internal exception receipt: c{64}/)).toBeVisible();
  await expect(page.getByText(/No settlement or balancing\./)).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
