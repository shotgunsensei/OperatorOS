import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47901';
const root='/api/modules/hoa-property-management/accounting-evidence';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyAccountingEvidence from './PropertyAccountingEvidence';
      createRoot(document.getElementById('root')!).render(<PropertyAccountingEvidence tenantId={${JSON.stringify(tenantId)}}/>);`,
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

test('390px synthetic evidence desk independently seals a partial credit and redacts references',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const unit={id:randomUUID(),name:'Synthetic Pines · B-17'};
  const ownerReceiptId=randomUUID();
  const obligation={id:randomUUID(),kind:'obligation',relatedId:null,amountCents:10001,method:null,recordedOn:'2026-02-10',
    sealedAt:'2026-12-13T04:00:00Z',sealHash:'a'.repeat(64),sourceRef:'FIXTURE-OBLIGATION',note:'Previously reviewed fictional obligation.',
    digest:'b'.repeat(64),canSeal:false};
  let intake:Record<string,unknown>|null=null;
  let credit:Record<string,unknown>|null=null;
  let reviewer=false;
  let sealed=0;
  const clean=(entry:Record<string,unknown>)=>({id:entry.id,kind:entry.kind,relatedId:entry.relatedId,amountCents:entry.amountCents,
    method:entry.method,recordedOn:entry.recordedOn,sealedAt:entry.sealedAt,sealHash:entry.sealHash});
  await installBundle(context,({path,method,body})=>{
    if(path===''&&method==='GET')return {status:200,body:{units:[unit],intakes:intake?[intake]:[]}};
    if(path==='/designation/'+unit.id)return {status:200,body:{receiptId:ownerReceiptId,asOf:'2026-02-01'}};
    if(method==='PUT'&&/^\/[^/]+$/.test(path)){
      expect(body).toEqual({unitId:unit.id,asOf:'2026-02-01',receiptId:ownerReceiptId,syntheticOnlyConfirmed:true});
      intake={id:path.slice(1),unitId:unit.id,ownerReceiptId,asOf:'2026-02-01'};
      return {status:201,body:intake};
    }
    if(method==='PUT'&&path.endsWith('/seal')&&credit){
      expect(reviewer).toBe(true);expect(body).toEqual({digest:'c'.repeat(64),internalOnlyConfirmed:true});
      sealed++;
      credit={...credit,sealedAt:'2026-12-13T04:15:00Z',sealHash:'d'.repeat(64)};
      return {status:200,body:credit};
    }
    if(method==='PUT'&&path.includes('/entries/')){
      expect(body).toEqual({kind:'historical_credit',amountCents:4250,relatedId:obligation.id,method:'check',sourceRef:'SYNTH-CHECK-REFERENCE',
        recordedOn:'2026-02-11',note:'Fictional historic reference only.',syntheticOnlyConfirmed:true});
      credit={...(body as Record<string,unknown>),id:path.split('/').at(-1),digest:'c'.repeat(64),sealedAt:null,sealHash:null};
      return {status:201,body:credit};
    }
    if(method==='GET'&&intake&&path==='/'+intake.id)return {status:200,body:{intake,
      entries:credit?[obligation,{...credit,canSeal:reviewer&&!credit.sealedAt}]:[obligation],
      statement:{obligationEvidenceCents:10001,historicalCreditCents:sealed?4250:0,reversalEvidenceCents:0,
        unmatchedEvidenceCents:sealed?5751:10001,entries:credit&&sealed?[clean(obligation),clean(credit)]:[clean(obligation)]}}};
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('combobox',{name:'Exact property unit',exact:true}).selectOption(unit.id);
  await page.getByLabel('Owner designation as of',{exact:true}).fill('2026-02-01');
  await page.getByRole('button',{name:'Verify designation receipt',exact:true}).click();
  await expect(page.getByText(new RegExp('Verified designation: '+ownerReceiptId))).toBeVisible();
  await page.getByRole('checkbox',{name:'I am entering synthetic training evidence only.',exact:true}).check();
  await page.getByRole('button',{name:'Open synthetic intake',exact:true}).click();
  await page.getByRole('combobox',{name:'Evidence type',exact:true}).selectOption('historical_credit');
  await page.getByRole('combobox',{name:'Related sealed evidence',exact:true}).selectOption(obligation.id);
  await page.getByRole('combobox',{name:'Historical method',exact:true}).selectOption('check');
  await page.getByLabel('Synthetic evidence amount (USD)',{exact:true}).fill('42.50');
  await page.getByLabel('Synthetic source reference',{exact:true}).fill('SYNTH-CHECK-REFERENCE');
  await page.getByLabel('Historical evidence date',{exact:true}).fill('2026-02-11');
  await page.getByLabel('Internal evidence notes',{exact:true}).fill('Fictional historic reference only.');
  await page.getByRole('checkbox',{name:'This evidence is synthetic and will not be posted.',exact:true}).check();
  await page.getByRole('button',{name:'Propose evidence for independent review',exact:true}).click();
  await expect(page.getByText('Evidence proposed; not included in the statement yet.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Seal internal evidence',exact:true})).toHaveCount(0);
  reviewer=true;
  await page.reload();
  await page.getByRole('combobox',{name:'Open saved intake',exact:true}).selectOption({label:'Synthetic Pines · B-17 · 2026-02-01'});
  await page.getByRole('checkbox',{name:/I independently reviewed/}).check();
  await page.getByRole('button',{name:'Seal internal evidence',exact:true}).click();
  const statement=page.getByRole('region',{name:'Redacted synthetic statement',exact:true});
  await expect(statement).toContainText('Unmatched evidence: $57.51 (not a balance due)');
  await expect(statement).not.toContainText('SYNTH-CHECK-REFERENCE');
  expect(sealed).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
