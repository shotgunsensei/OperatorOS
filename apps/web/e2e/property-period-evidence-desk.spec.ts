import { expect, test, type BrowserContext } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:48021';
const planId=randomUUID(),reviewId=randomUUID();
const root='/api/modules/hoa-property-management/period-evidence-packets';
const originalRoot='/api/modules/hoa-property-management/vendor-historical-refs';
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
    if(url.pathname.startsWith(originalRoot+'/')){
      const original=fixture({path:'/original'+url.pathname.slice(originalRoot.length),method:req.method(),headers:req.headers(),body:null});
      return route.fulfill({status:original.status,json:original.body??{},headers:{'cache-control':'no-store'}});
    }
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
 let packetId:string|null=null,reviewer=false,reviewed=false,stale=false,writes=0,lostReviewResponse=false,failReviewRead=false;
 const nativeCloseoutId=randomUUID();
 await installBundle(context,({path,method,body})=>{
  if(path==='/source-choices/'+planId+'/'+reviewId+'?month=2025-08'&&method==='GET')return {status:200,body:{
    assessment,sources:packetId?[]:[vendor],coverage:stale?'no-current-verified-vendor':packetId?'already-in-packets':'ready-to-record',
    packets:packetId?[{id:packetId,vendorDate:vendor.date,vendorCents:vendor.cents,
     reviewState:stale?'source-changed':reviewed?'reviewed':reviewer?'ready-for-review':'independent-manager-needed',
     reviewedAt:reviewed?'2026-12-13T09:00:00Z':null}]:[]}};
  if(method==='GET'&&path==='/original/'+vendor.id)return {status:200,body:{reference:{
    id:vendor.id,reviewId:nativeCloseoutId,verifiedAt:'2026-12-13T09:00:00Z',verificationHash:vendor.receipt,
    occurredOn:vendor.date,amountCents:vendor.cents,verificationNote:'Redacted fixture field'}}};
  if(method==='PUT')writes++;
  if(method==='PUT'&&path.startsWith('/'+planId+'/')&&!path.endsWith('/review')){
   expect(reviewer).toBe(false);expect(body).toEqual({month:'2025-08',assessmentId:reviewId,vendorEvidenceId:vendor.id,
     assessmentSeal:assessment.receipt,vendorSeal:vendor.receipt,limitedEvidenceConfirmed:true});
   packetId=path.split('/').at(-1)!;return {status:201,body:{id:packetId}};
  }
  if(method==='GET'&&path==='/'+planId+'/'+packetId){
   if(failReviewRead){failReviewRead=false;return {status:503};}
   return {status:200,body:{id:packetId,evidence:{assessment,vendor},
    proposalHash:'c'.repeat(64),reviewHash:reviewed?'d'.repeat(64):null,sourceCurrent:!stale,vendorSourceId:stale?null:vendor.id,canReview:!stale&&reviewer&&!reviewed,reviewedByCurrentActor:reviewed&&reviewer}};}
  if(method==='PUT'&&path==='/'+planId+'/'+packetId+'/review'){
    expect(reviewer).toBe(true);expect(body).toEqual({proposalHash:'c'.repeat(64),independentScopeConfirmed:true});
    reviewed=true;
    if(lostReviewResponse){failReviewRead=true;return {status:200,abort:true};}
    return {status:200,body:{id:packetId,reviewHash:'d'.repeat(64)}};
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
 await expect(page.getByRole('combobox',{name:'Open existing packet'})).toContainText('Your draft: another manager must review');
 await expect(page.getByRole('region',{name:'Local journal draft worksheet'})).toHaveCount(0);
 reviewer=true;await page.reload();
 await page.getByRole('button',{name:'Find verified sources for this unit'}).click();
 const queue=page.getByRole('combobox',{name:'Open existing packet'});
 await expect(queue).toContainText('Ready for your independent review');
 await queue.selectOption(packetId!);
 await page.getByRole('button',{name:'Open exact vendor evidence'}).click();
 const original=page.getByRole('region',{name:'Original verified vendor reference'});
 await expect(original).toContainText(nativeCloseoutId);
 await expect(original).not.toContainText('Redacted fixture field');
 await page.getByRole('checkbox',{name:/I verified both frozen references/}).check();
 lostReviewResponse=true;
 await page.getByRole('button',{name:'Review exact evidence packet'}).click();
 await expect(page.getByRole('alert')).toContainText('Could not confirm the exact independent review');
 await expect(page.getByRole('button',{name:'Review exact evidence packet'})).toHaveCount(0);
 await expect(page.getByRole('region',{name:'Local journal draft worksheet'})).toHaveCount(0);
 expect(writes).toBe(2);
 await page.getByRole('button',{name:'Check original independent review'}).click();
 await expect(page.getByRole('status')).toHaveText('Independent evidence review recorded. No period was closed.');
 expect(writes).toBe(2);
 await expect(queue).toContainText('Independently reviewed');
 const journal=page.getByRole('region',{name:'Local journal draft worksheet'});
 await expect(journal).toBeVisible();
 for(const side of ['Debit','Credit']){
  await journal.getByLabel(side+' fund').selectOption('operating');
  await journal.getByLabel(side+' account label').fill(side==='Debit'?'Expense':'Bank');
  await journal.getByLabel(side+' amount (USD)').fill('20.01');
 }
 await journal.getByLabel('Credit fund').selectOption('reserve');
 await journal.getByRole('button',{name:'Check draft balance'}).click();
 await expect(journal.getByRole('alert')).toContainText('same operating or reserve fund');
 await journal.getByLabel('Credit fund').selectOption('operating');
 await journal.getByLabel('Credit amount (USD)').fill('20.00');
 await journal.getByRole('button',{name:'Check draft balance'}).click();
 await expect(journal.getByRole('alert')).toContainText('differ by 1 cents');
 await journal.getByLabel('Credit amount (USD)').fill('20.01');
 await journal.getByRole('button',{name:'Check draft balance'}).click();
 await expect(journal.getByRole('status')).toContainText('2001 cents on each side');
 await journal.getByRole('button',{name:'Add debit line'}).click();
 await expect(journal.getByRole('status')).toHaveCount(0);
 await journal.getByLabel('Debit amount (USD)',{exact:true}).fill('15.00');
 await journal.getByLabel('Debit line 2 account label').fill('Permit fees');
 await journal.getByRole('button',{name:'Calculate one missing amount'}).click();
 await expect(journal.getByText(/^Debit line 2 would need \$5\.01/)).toBeVisible();
 await expect(journal.getByLabel('Debit line 2 amount (USD)')).toHaveValue('');
 await expect(journal.getByRole('button',{name:'Download balanced draft handoff'})).toHaveCount(0);
 expect(writes).toBe(2);
 await journal.getByLabel('Debit line 2 amount (USD)').fill('5.01');
 await expect(journal.getByText(/^Debit line 2 would need/)).toHaveCount(0);
 await journal.getByRole('button',{name:'Check draft balance'}).click();
 await expect(journal.getByRole('status')).toContainText('2001 cents on each side');
 const exportButton=journal.getByRole('button',{name:'Download balanced draft handoff'});
 const download=page.waitForEvent('download');
 await exportButton.click();
 const exported=await download;
 expect(exported.suggestedFilename()).toBe('hoa-balancing-draft.txt');
 const note=await readFile((await exported.path())!,'utf8');
 expect(note).toContain('DEBIT | Expense | $15.00');
 expect(note).toContain('DEBIT | Permit fees | $5.01');
 expect(note).toContain('CREDIT | Bank | $20.01');
 expect(note).not.toContain(vendor.id);
 expect(note).not.toContain(assessment.receipt);
 stale=true;
 let unexpectedDownload=false;
 page.once('download',()=>{unexpectedDownload=true;});
 await exportButton.click();
 await expect(journal.getByRole('alert')).toContainText('No file was created.');
 expect(unexpectedDownload).toBe(false);
 stale=false;
 await journal.getByRole('button',{name:'Remove last debit line'}).click();
 await expect(exportButton).toHaveCount(0);
 await expect(journal.getByRole('status')).toHaveCount(0);
 await expect(journal.getByLabel('Debit amount (USD)',{exact:true})).toHaveValue('15.00');
 expect(writes).toBe(2);
 await journal.getByRole('button',{name:'Clear local worksheet'}).click();
 await expect(journal.getByRole('status')).toHaveCount(0);
 stale=true;
 await page.getByRole('button',{name:'Open exact vendor evidence'}).click();
 await expect(page.getByRole('alert')).toContainText('Nothing was opened.');
 await expect(original).toHaveCount(0);
 await expect(journal).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Open exact vendor evidence'})).toHaveCount(0);
 await page.getByRole('button',{name:'Find verified sources for this unit'}).click();
 await expect(queue).toContainText('Historical only: exact evidence changed');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
