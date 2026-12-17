import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
const tenant='pet-fixture',origin='http://127.0.0.1:42022';
const invoice={id:'inv-a',tenantId:tenant,kind:'visit_invoice',version:2,status:'approved',data:{
 invoiceRevision:1,totalCents:8000,petName:'Synthetic Pup',visitDate:'2026-01-02',lineLabel:'Training',quantity:1,unitCents:8000,subtotalCents:8000,discountCents:0,
}};
function receipt(id:string,sequence:number,event:string,amountCents:number,sourcePaymentId:string|null){
 return {id,tenantId:tenant,kind:'visit_invoice_evidence',version:1,status:'recorded',data:{
  invoiceId:invoice.id,invoiceVersion:2,invoiceRevision:1,invoiceTotalCents:8000,sequence,event,amountCents,sourcePaymentId,
  externalDate:'2026-01-0'+(sequence+2),externalEvidenceVerified:true,referenceDigest:String(sequence).repeat(64),
 }};
}
const payment=receipt('partly-refunded',1,'payment',4000,null);
const refund=receipt('refund-a',2,'refund',1500,payment.id);
const intact=receipt('untouched',3,'payment',2000,null);
const reversed=receipt('was-reversed',4,'payment',1000,null);
const reversal=receipt('reverse-a',5,'reversal',1000,reversed.id);
for(const scenario of ['eligible','contradictory'] as const){
 test('390px Pet invoice offers only eligible historical adjustment sources: '+scenario,async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[invoice,payment,refund,intact,reversed,scenario==='eligible'?reversal:{...reversal,data:{...reversal.data,amountCents:900}}];
  const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';
    import {PetVisitInvoiceDesk} from './src/components/industry/PetVisitInvoiceDesk';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    const root=document.querySelector('main');root.dataset.writes='0';
    createRoot(root).render(<PetVisitInvoiceDesk store={{canManage:true,records:${JSON.stringify(records)},create:async(input)=>{root.dataset.writes=String(Number(root.dataset.writes)+1);root.dataset.source=input.data.sourcePaymentId;}}} canWrite ready/>);`,
   loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'pet-invoice-evidence-sources.js',
   define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',
   alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',route=>route.request().url()===origin+'/'?route.fulfill({
   contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><main></main>'}):route.abort());
  await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Visit invoices',{exact:true}).click();
  const desk=page.getByRole('region',{name:'Historical external invoice evidence'});
  const record=desk.getByRole('button',{name:'Record historical evidence'});
  const csv=desk.getByRole('button',{name:'Download redacted evidence CSV'});
  if(scenario==='contradictory'){
   await expect(csv).toHaveCount(0);
   await expect(record).toBeDisabled();
   await expect(desk.getByText('Recorded evidence could not be verified. Refresh this invoice before adding or exporting records.')).toBeVisible();
  }else{
   await expect(csv).toBeVisible();
   const event=desk.getByLabel('Evidence type');
   await event.selectOption('refund');
   const source=desk.getByLabel('Exact original payment');
   await expect(source.locator('option')).toHaveCount(3);
   await expect(source.locator('option[value="partly-refunded"]')).toContainText('$25.00 eligible');
   await source.selectOption(payment.id);
   await desk.getByLabel('Recorded amount in USD').fill('25.01');
   await desk.getByLabel('External record date').fill('2026-01-08');
   await desk.getByLabel('Opaque external reference').fill('EXTERNAL_FIXTURE');
   await desk.getByRole('checkbox').check();
   await record.click();
   await expect(desk.getByRole('alert')).toContainText('Use an amount at or below $25.00');
   await expect(page.locator('main')).toHaveAttribute('data-writes','0');
   await event.selectOption('reversal');
   await expect(source.locator('option')).toHaveCount(2);
   await expect(source).toHaveValue('');
   await source.selectOption(intact.id);
   await desk.getByLabel('Recorded amount in USD').fill('20.00');
   await record.click();
   await expect(page.locator('main')).toHaveAttribute('data-source',intact.id);
   await expect(page.locator('main')).toHaveAttribute('data-writes','1');
  }
 });
}
