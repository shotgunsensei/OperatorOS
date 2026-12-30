import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47831';
const root='/api/modules/hoa-property-management/assessment-reviews';
const tenantId=randomUUID();
const unit={id:randomUUID(),name:'Synthetic Pines · B-17'};
const unit2={id:randomUUID(),name:'Synthetic Pines · B-18'};


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyAssessmentReviewDesk from './PropertyAssessmentReviewDesk';
      createRoot(document.getElementById('root')!).render(<PropertyAssessmentReviewDesk tenantId={${JSON.stringify(tenantId)}}/>);`,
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

test('manager on a 390px screen rejects stale ownership and exports only an approved receipt',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const previews=new Map<string,Record<string,unknown>>();
  const pin1={unitId:unit.id,ownershipReceiptId:randomUUID(),ownerAccountId:randomUUID()};
  const pin2={unitId:unit2.id,ownershipReceiptId:randomUUID(),ownerAccountId:randomUUID()};
  let amountCount=0;
  await installBundle(context,({path,method,body,headers})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(path==='/routing-options')return {status:200,body:{units:[unit,unit2]}};
    const id=path.split('/')[1];
    if(method==='PUT'&&!path.endsWith('/confirm')){
      expect(body).toMatchObject({label:'Synthetic internal preview',effectiveOn:'2026-09-01',centsPerUnit:4267,unitIds:[unit.id,unit2.id]});
      amountCount++;
      const preview={id,label:'Synthetic internal preview',effectiveOn:'2026-09-01',centsPerUnit:4267,totalCents:8534,
        units:[pin1,pin2],reviewDigest:String(amountCount).repeat(64),state:'previewed',createdAt:'2026-12-13T04:00:00.000Z',approvedAt:null};
      previews.set(id,preview);
      return {status:201,body:preview};
    }
    const current=previews.get(id);
    if(path.endsWith('/confirm')&&method==='PUT'&&current){
      expect(body).toEqual({reviewDigest:current.reviewDigest,internalOnlyConfirmed:true});
      if(current.reviewDigest==='1'.repeat(64))return {status:409};
      const approved={...current,state:'approved',approvedAt:'2026-12-13T04:05:00.000Z'};
      previews.set(id,approved);
      return {status:200,body:approved};
    }
    if(method==='GET'&&current)return {status:200,body:current};
    return {status:404};
  });
  await openFixture(page);
  const fill=async()=>{
    await page.getByLabel('Review title',{exact:true}).fill('Synthetic internal preview');
    await page.getByLabel('Ownership effective date',{exact:true}).fill('2026-09-01');
    await page.getByLabel('Amount per selected unit (USD)',{exact:true}).fill('42.67');
    await page.getByRole('checkbox',{name:unit.name,exact:true}).check();
    await page.getByRole('checkbox',{name:unit2.name,exact:true}).check();
    await page.getByRole('button',{name:'Create sealed preview',exact:true}).click();
    await expect(page.getByText(/\$42\.67 each · \$85\.34 total/)).toBeVisible();
  };
  const approve=async()=>{
    await page.getByRole('checkbox',{name:/I verified these selected units/}).check();
    await page.getByRole('button',{name:'Approve internal review',exact:true}).click();
  };
  await fill();
  await approve();
  await expect(page.getByRole('alert')).toContainText('Ownership changed');
  await expect(page.getByRole('button',{name:'Approve internal review',exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Download approved receipt (JSON)',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Reload choices and start a fresh preview',exact:true}).click();
  await fill();
  await approve();
  await expect(page.getByText('Approved internal review',{exact:true})).toBeVisible();
  const download=page.waitForEvent('download');
  await page.getByRole('button',{name:'Download approved receipt (JSON)',exact:true}).click();
  const receipt=await download;
  expect(receipt.suggestedFilename()).toMatch(/^hoa-internal-review-[0-9a-f-]+\.json$/);
  const stream=await receipt.createReadStream();
  const chunks:Buffer[]=[];
  for await(const chunk of stream)chunks.push(Buffer.from(chunk));
  const exported=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  expect(exported).toMatchObject({kind:'HOA_INTERNAL_ASSESSMENT_REVIEW_RECEIPT',centsPerUnit:4267,totalCents:8534,
    units:[{unitId:pin1.unitId,ownershipReceiptId:pin1.ownershipReceiptId},{unitId:pin2.unitId,ownershipReceiptId:pin2.ownershipReceiptId}]});
  expect(JSON.stringify(exported)).not.toContain(pin1.ownerAccountId);
  expect(JSON.stringify(exported)).not.toContain(pin2.ownerAccountId);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});


test('390px manager seals explicit planning exclusions without treating them as liability waivers',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const pin={unitId:unit.id,ownershipReceiptId:randomUUID()},scope={scopeDigest:'b'.repeat(64),planningOnly:true,excluded:[{unitId:unit2.id,
    reason:'ownership_review_needed',unitVersion:1,unitLabel:unit2.name}]};let current:Record<string,unknown>|null=null;
  await installBundle(context,({path,method,body})=>{
    if(path==='/routing-options')return {status:200,body:{units:[unit,unit2]}};
    if(method==='PUT'&&!path.endsWith('/confirm')){
      expect(body).toMatchObject({label:'Internal scenario',effectiveOn:'2026-09-01',centsPerUnit:4267,unitIds:[unit.id],
        excludedUnits:[{unitId:unit2.id,reason:'ownership_review_needed'}]});
      current={id:path.slice(1),label:'[Scope plan] Internal scenario',effectiveOn:'2026-09-01',centsPerUnit:4267,totalCents:4267,units:[pin],
        reviewDigest:'a'.repeat(64),planningScope:scope,state:'previewed',createdAt:'2026-12-13T04:00:00.000Z',approvedAt:null};
      return {status:201,body:current};
    }
    if(method==='PUT'&&path.endsWith('/confirm')&&current){
      expect(body).toEqual({reviewDigest:'a'.repeat(64),scopeDigest:scope.scopeDigest,internalOnlyConfirmed:true});
      current={...current,state:'approved',approvedAt:'2026-12-13T04:05:00.000Z'};return {status:200,body:current};
    }
    if(method==='GET'&&current)return {status:200,body:current};
    return {status:404};
  });
  await openFixture(page);
  await page.getByLabel('Review title',{exact:true}).fill('Internal scenario');
  await page.getByLabel('Ownership effective date',{exact:true}).fill('2026-09-01');
  await page.getByLabel('Amount per selected unit (USD)',{exact:true}).fill('42.67');
  await page.getByRole('checkbox',{name:unit.name,exact:true}).check();
  await page.getByText('Explicit planning exclusions (0)',{exact:true}).click();
  await page.getByLabel(unit2.name+' planning reason').selectOption('ownership_review_needed');
  await page.getByRole('button',{name:'Create sealed preview'}).click();
  const scopePane=page.getByRole('region',{name:'Confirmed planning exclusions'});
  await expect(scopePane.getByText(/Ownership review needed/)).toBeVisible();
  await expect(scopePane.getByText(/No legal exemption/)).toBeVisible();
  await page.getByRole('checkbox',{name:/I verified these selected units/}).check();
  await page.getByRole('button',{name:'Approve internal review'}).click();
  await expect(page.getByText('Approved internal review',{exact:true})).toBeVisible();
  await expect(scopePane).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});


test('390px manager resumes exact pending assessments and approves distinct reviewed scenarios without posting',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const records=[unit,unit2].map((u,index)=>({id:randomUUID(),label:'Planning '+(index+1),effectiveOn:'2027-01-01',centsPerUnit:4000,totalCents:4000,unitCount:1,createdAt:'2026-12-28T12:00:00Z',approvedAt:null,state:'previewed',units:[{unitId:u.id,ownershipReceiptId:randomUUID()}],reviewDigest:String(index+1).repeat(64)}));
 let writes=0;await installBundle(context,({path,method,body})=>{
  if(path==='/routing-options')return {status:200,body:{units:[unit,unit2]}};
  if(path==='/pending')return {status:200,body:{reviews:records,more:false}};
  if(path==='/confirm-batch'&&method==='PUT'){writes++;expect(body).toEqual({reviews:records.map(row=>({reviewId:row.id,reviewDigest:row.reviewDigest})),internalOnlyConfirmed:true});return {status:200,body:{reviews:records.map(row=>({...row,state:'approved',approvedAt:'2026-12-28T12:01:00Z'})),internalOnly:true}};}
  const row=records.find(row=>path==='/'+row.id);return row?{status:200,body:row}:{status:404};
 });await openFixture(page);await page.getByRole('button',{name:'Load pending assessment reviews'}).click();
 for(const row of records){await page.getByRole('button',{name:'Inspect '+row.label}).click();await page.getByRole('checkbox',{name:'I verified '+row.label+', its exact ownership and amount for internal review only.'}).check();}
 await page.getByRole('button',{name:'Approve selected internal reviews (2)'}).click();await expect(page.getByText('Selected internal reviews approved together. No charges, balances or notices were created.')).toBeVisible();expect(writes).toBe(1);
});
