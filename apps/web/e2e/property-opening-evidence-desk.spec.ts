import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47971';
const root='/api/modules/hoa-property-management/synthetic-opening-evidence';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertySyntheticOpeningEvidence from './PropertySyntheticOpeningEvidence';
      createRoot(document.getElementById('root')!).render(<PropertySyntheticOpeningEvidence tenantId={${JSON.stringify(tenantId)}}/>);`,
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

test('390px synthetic opening desk only shows a redacted statement after independent exact review',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const intake={id:randomUUID(),unitId:randomUUID(),unitName:'Synthetic Pines · S-2',ownerReceiptId:randomUUID(),asOf:'2026-02-01'};
  let opening:Record<string,unknown>|null=null;
  let independent=false;
  let statement:Record<string,unknown>|null=null;
  await installBundle(context,({path,method,body})=>{
    if(path===''&&method==='GET')return {status:200,body:{intakes:opening?[]:[intake],openings:opening?[opening]:[]}};
    if(method==='PUT'&&path.startsWith('/intakes/')){
      expect(body).toEqual({openingCents:-12507,expectedOwnerReceiptId:intake.ownerReceiptId,sourceCode:'FIXTURE-OPENING-01',
        note:'Synthetic archived opening evidence.',syntheticOnlyConfirmed:true});
      opening={...(body as Record<string,unknown>),id:path.split('/').at(-1),asOf:intake.asOf,unitId:intake.unitId,
        ownerReceiptId:intake.ownerReceiptId,digest:'a'.repeat(64),reviewedAt:null};
      return {status:201,body:opening};
    }
    if(method==='PUT'&&path.endsWith('/review')&&opening){
      expect(independent).toBe(true);
      expect(body).toEqual({digest:'a'.repeat(64),syntheticOnlyConfirmed:true});
      opening={...opening,reviewedAt:'2026-12-13T04:00:00Z'};
      statement={id:opening.id,unitId:intake.unitId,ownerReceiptId:intake.ownerReceiptId,asOf:intake.asOf,openingCents:-12507,
        reviewedAt:opening.reviewedAt,reviewHash:'b'.repeat(64),nonPosting:true};
      return {status:200,body:{opening,statement}};
    }
    if(method==='GET'&&opening&&path==='/'+opening.id)return {status:200,body:{opening,statement,canReview:independent&&!opening.reviewedAt}};
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('combobox',{name:'Verified unit and dated owner intake',exact:true}).selectOption(intake.id);
  await expect(page.getByText(new RegExp('Owner designation receipt: '+intake.ownerReceiptId))).toBeVisible();
  await page.getByLabel('Historical opening amount (signed USD)',{exact:true}).fill('-125.07');
  await page.getByLabel('Opaque synthetic source code',{exact:true}).fill('FIXTURE-OPENING-01');
  await page.getByLabel('Synthetic evidence note',{exact:true}).fill('Synthetic archived opening evidence.');
  await page.getByRole('checkbox',{name:/This exact opening fact is synthetic/}).check();
  await page.getByRole('button',{name:'Record exact opening fact',exact:true}).click();
  await expect(page.getByText('The redacted statement is unavailable until independent approval.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Approve synthetic opening statement',exact:true})).toHaveCount(0);
  independent=true;
  await page.reload();
  await page.getByRole('combobox',{name:'Open recorded opening evidence',exact:true}).selectOption({label:'2026-02-01 · Awaiting independent review · '+String((opening as Record<string,unknown>|null)?.id)});
  await page.getByRole('checkbox',{name:/I independently reviewed/}).check();
  await page.getByRole('button',{name:'Approve synthetic opening statement',exact:true}).click();
  const redacted=page.getByRole('region',{name:'Approved redacted opening statement',exact:true});
  await expect(redacted).toContainText('As of 2026-02-01: -$125.07 (-12507 cents)');
  await expect(redacted).toContainText('Not a balance due');
  await expect(redacted).not.toContainText('FIXTURE-OPENING-01');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
