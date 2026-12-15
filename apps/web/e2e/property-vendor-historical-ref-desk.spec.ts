import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47941';
const root='/api/modules/hoa-property-management/vendor-historical-refs';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyVendorHistoricalReference from './PropertyVendorHistoricalReference';
      createRoot(document.getElementById('root')!).render(<PropertyVendorHistoricalReference tenantId={${JSON.stringify(tenantId)}}/>);`,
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

test('390px historical reference review matches full invoice and requires a different verifier',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const invoice={id:randomUUID(),invoiceReference:'Synthetic accepted invoice',quoteCents:10001,invoiceCents:10789,sourceDigest:'a'.repeat(64)};
  let record:Record<string,unknown>|null=null;
  let independent=false,proposals=0,verified=0;
  await installBundle(context,({path,method,body})=>{
    if(path===''&&method==='GET')return {status:200,body:{reviewedInvoices:record?[]:[invoice],refs:record?[record]:[]}};
    if(method==='PUT'&&/^\/[^/]+$/.test(path)){
      expect(body).toEqual({reviewId:invoice.id,sourceDigest:invoice.sourceDigest,referenceCode:'FIXTURE-HISTORICAL-REF',
        amountCents:10789,occurredOn:'2026-12-01',evidenceOnlyConfirmed:true});
      proposals++;
      record={...(body as Record<string,unknown>),id:path.slice(1),digest:'b'.repeat(64),verifiedAt:null,verificationHash:null,verificationNote:null};
      return {status:201,body:record};
    }
    if(method==='PUT'&&path.endsWith('/verify')&&record){
      expect(independent).toBe(true);
      expect(body).toEqual({digest:'b'.repeat(64),note:'Compared the fictional history with the retained reference.',evidenceOnlyConfirmed:true});
      verified++;
      record={...record,verifiedAt:'2026-12-13T04:15:00Z',verificationHash:'c'.repeat(64),
        verificationNote:'Compared the fictional history with the retained reference.'};
      return {status:200,body:record};
    }
    if(method==='GET'&&record&&path==='/'+record.id)return {status:200,body:{reference:record,canVerify:independent&&!record.verifiedAt}};
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('combobox',{name:'Reviewed invoice',exact:true}).selectOption(invoice.id);
  await expect(page.getByText('Quote $100.01 · Reviewed invoice $107.89',{exact:true})).toBeVisible();
  await page.getByLabel('Opaque internal reference',{exact:true}).fill('FIXTURE-HISTORICAL-REF');
  await page.getByLabel('Historical amount (USD)',{exact:true}).fill('100.01');
  await page.getByLabel('Historical occurrence date',{exact:true}).fill('2026-12-01');
  await page.getByRole('checkbox',{name:/I checked an existing historical reference/}).check();
  await page.getByRole('button',{name:'Record historical reference',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Enter the exact reviewed invoice amount');
  expect(proposals).toBe(0);
  await page.getByLabel('Historical amount (USD)',{exact:true}).fill('107.89');
  await page.getByRole('button',{name:'Record historical reference',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Awaiting independent reviewer',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Verify historical evidence',exact:true})).toHaveCount(0);
  independent=true;
  await page.reload();
  await page.getByRole('combobox',{name:'Open saved historical reference',exact:true}).selectOption({label:'FIXTURE-HISTORICAL-REF · Awaiting independent reviewer'});
  await page.getByLabel('Independent verification note',{exact:true}).fill('Compared the fictional history with the retained reference.');
  await page.getByRole('checkbox',{name:/I separately reviewed/}).check();
  await page.getByRole('button',{name:'Verify historical evidence',exact:true}).click();
  await expect(page.getByText(/Verification receipt: c{64}/)).toBeVisible();
  expect(proposals).toBe(1);expect(verified).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
