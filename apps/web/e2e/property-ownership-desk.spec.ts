import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47821';
const root='/api/modules/hoa-property-management/primary-owner-ledger';
const tenantId=randomUUID();
const unit={id:randomUUID(),name:'Synthetic Pines · B-17'};


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyOwnershipDesk from './PropertyOwnershipDesk';
      createRoot(document.getElementById('root')!).render(<PropertyOwnershipDesk tenantId={${JSON.stringify(tenantId)}}/>);`,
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
  page.on('response',response=>{if(response.url()===origin+root+'/routing-options')access=true;});
  await page.goto(origin+'/portal');
  await expect.poll(()=>access||errors.length>0,{message:'Ownership fixture never fetched access or surfaced a runtime error'}).toBe(true);
  expect(errors,'Preventive fixture runtime errors').toEqual([]);
}

test('manager on a 390px phone sees as-of and future periods, then safely recovers a transfer receipt',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const oldOwner={id:randomUUID(),name:'Synthetic Original Owner'};
  const futureOwner={id:randomUUID(),name:'Synthetic Scheduled Owner'};
  const nextOwner={id:randomUUID(),name:'Synthetic New Primary'};
  const original={id:randomUUID(),unitId:unit.id,ownerAccountId:oldOwner.id,effectiveOn:'2026-01-01',
    recordedAt:'2026-01-01T00:00:00.000Z',priorId:null,untilOnExclusive:'2035-07-01'};
  const scheduled={id:randomUUID(),unitId:unit.id,ownerAccountId:futureOwner.id,effectiveOn:'2035-07-01',
    recordedAt:'2026-01-02T00:00:00.000Z',priorId:original.id,untilOnExclusive:null};
  let receipt:{id:string;unitId:string;ownerAccountId:string;effectiveOn:string;recordedAt:string;priorId:string}|null=null;
  let first:{path:string;body:unknown}|null=null;
  let writes=0;
  await installBundle(context,({path,method,body})=>{
    if(path==='/routing-options')return {status:200,body:{units:[unit],principals:[oldOwner,futureOwner,nextOwner]}};
    if(path==='/'+unit.id&&method==='GET'){
      return {status:200,body:{asOf:'2026-06-01',primary:original,timeline:receipt?
        [{...receipt,untilOnExclusive:null},{...scheduled,untilOnExclusive:receipt.effectiveOn},original]:[scheduled,original]}};
    }
    if(method==='PUT'&&path.startsWith('/'+unit.id+'/transfers/')){
      expect(body).toEqual({ownerAccountId:nextOwner.id,effectiveOn:'2035-08-01',expectedPriorId:scheduled.id,sourceConfirmed:true});
      if(!first){
        first={path,body};writes++;
        receipt={id:path.split('/').at(-1)!,unitId:unit.id,ownerAccountId:nextOwner.id,effectiveOn:'2035-08-01',
          recordedAt:'2026-01-03T00:00:00.000Z',priorId:scheduled.id};
        return {status:200,abort:true};
      }
      expect({path,body}).toEqual(first);
      return {status:200,body:receipt};
    }
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('combobox',{name:'Property unit',exact:true}).selectOption(unit.id);
  await page.getByLabel('Ownership as of',{exact:true}).fill('2026-06-01');
  await page.getByRole('button',{name:'Load ownership timeline',exact:true}).click();
  const selected=page.getByRole('region',{name:'Ownership on selected date'});
  await expect(selected).toContainText(oldOwner.name);
  await expect(selected).not.toContainText(futureOwner.name);
  await expect(page.getByText('A future designation is already on the ledger.',{exact:false})).toBeVisible();
  await expect(page.getByText(scheduled.id,{exact:false}).first()).toBeVisible();
  await page.getByRole('combobox',{name:'Verified owner account',exact:true}).selectOption(nextOwner.id);
  await page.getByLabel('Transfer effective date',{exact:true}).fill('2035-08-01');
  await page.getByRole('checkbox',{name:/I verified the unit/}).check();
  await page.getByRole('button',{name:'Record verified designation',exact:true}).click();
  await expect(page.getByRole('button',{name:'Retry the same transfer',exact:true})).toBeVisible();
  await expect(page.getByRole('combobox',{name:'Verified owner account',exact:true})).toBeDisabled();
  await page.getByRole('button',{name:'Retry the same transfer',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Transfer recorded',exact:true})).toBeVisible();
  await expect(page.getByRole('region',{name:'Designation history'})).toContainText(nextOwner.name);
  await expect(selected).toContainText(oldOwner.name);
  expect(writes).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('manager imports two reviewed dated designations and reconciles exact receipts on mobile',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const other={id:randomUUID(),name:'Synthetic Pines C-19'};
  const owner={id:randomUUID(),name:'Synthetic Owner, Example'};
  const previous=randomUUID();
  type ImportRow={transferId:string;unitId:string;ownerAccountId:string;effectiveOn:string;expectedPriorId?:string|null};
  let reviewed:ImportRow[]=[];
  let saved:unknown=null;
  let receiptRows:Array<{id:string;unitId:string;ownerAccountId:string;effectiveOn:string;priorId:string|null;recordedAt:string;untilOnExclusive:null}>=[];
  let actualCommits=0;
  await installBundle(context,({path,method,body})=>{
    if(path==='/routing-options')return {status:200,body:{units:[unit,other],principals:[owner]}};
    if(path==='/imports/preview'&&method==='POST'){
      const rows=(body as {rows:ImportRow[]}).rows;
      expect(rows.map(row=>[row.unitId,row.ownerAccountId,row.effectiveOn])).toEqual([
        [unit.id,owner.id,'2026-10-01'],[other.id,owner.id,'2026-10-02']]);
      reviewed=rows.map((row,index)=>({...row,expectedPriorId:index?null:previous}));
      return {status:200,body:{rows:reviewed.map((row,index)=>({...row,unitName:index?other.name:unit.name,
        ownerName:owner.name,priorEffectiveOn:index?null:'2026-01-01'}))}};
    }
    if(path==='/imports'&&method==='PUT'){
      expect(body).toEqual({rows:reviewed,sourceConfirmed:true});
      if(!saved){
        saved=body;actualCommits++;
        receiptRows=reviewed.map(row=>({id:row.transferId,unitId:row.unitId,ownerAccountId:row.ownerAccountId,
          effectiveOn:row.effectiveOn,priorId:row.expectedPriorId??null,recordedAt:'2026-09-30T12:00:00Z',untilOnExclusive:null}));
        return {status:201,abort:true};
      }
      expect(body).toEqual(saved);
      return {status:200,body:{events:receiptRows}};
    }
    if(path==='/'+unit.id&&method==='GET')return {status:200,body:{asOf:'2026-10-01',primary:receiptRows[0],timeline:[receiptRows[0]]}};
    return {status:404};
  });
  await openFixture(page);
  const csv=page.getByRole('textbox',{name:'Ownership CSV',exact:true});
  await csv.fill('unit,owner,effectiveOn\n'+unit.id+',"Synthetic Owner, Example",2026-10-01\n'+other.id+','+owner.id+',2026-10-02');
  await page.getByRole('button',{name:'Preview import',exact:true}).click();
  const review=page.getByRole('region',{name:'Review ownership import'});
  await expect(review).toContainText(previous);
  await expect(review).toContainText(other.name);
  await expect(page.getByRole('button',{name:'Record reviewed import'})).toBeDisabled();
  await review.getByRole('checkbox').check();
  await page.getByRole('button',{name:'Record reviewed import'}).click();
  await expect(page.getByRole('button',{name:'Retry exact import'})).toBeVisible();
  await expect(csv).toBeDisabled();
  await page.getByRole('button',{name:'Retry exact import'}).click();
  const receipts=page.getByRole('region',{name:'Ownership import receipts'});
  await expect(receipts).toContainText('Confirmed 2 recorded designations');
  await expect(receipts).toContainText(receiptRows[1].id);
  await receipts.getByRole('button',{name:'Open designation timeline'}).first().click();
  await expect(page.getByRole('region',{name:'Ownership on selected date'})).toContainText(owner.name);
  expect(actualCommits).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
