import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test('390px an unconfirmed Consignment refund record recovers only the same manager’s exact saved return',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41997';
  const tenant='synthetic-refund-tenant',path='/api/modules/consignment/industry-operations';
  const stamp='2026-12-14T10:00:00Z';
  const checkout={id:'checkout',tenantId:tenant,kind:'recorded_cart',title:'Immutable receipt',status:'recorded',version:1,updatedAt:stamp,
    data:{receiptLines:JSON.stringify([{id:'stock',title:'Jacket',sku:'SYN-TAG',proceedsCents:1101}]),
      tenderReference:'EXTERNAL-SALE',recordedOn:'2026-12-14',externalTaxCents:0}};
  const stock={id:'stock',tenantId:tenant,kind:'stock_item',title:'Jacket',status:'sold',version:2,updatedAt:stamp,data:{checkoutReceiptId:'checkout'}};
  const data={checkoutId:'checkout',stockId:'stock',expectedVersion:2,originalReference:'EXTERNAL-SALE',refundReference:'EXTERNAL-REFUND',
    returnDate:'2026-12-14',refundedItemCents:1101,disposition:'quarantine',reason:'Synthetic exact recorded outside refund.'};
  const saved={id:'original-return',tenantId:tenant,kind:'checkout_line_return',title:'Original line return',status:'recorded',version:1,updatedAt:stamp,data};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import ReturnDesk from './src/components/industry/ConsignmentCheckoutLineReturn';
    import {useIndustryRecords} from './src/components/industry/useIndustryRecords';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    function Desk(){
      const ops=useIndustryRecords('consignment',${JSON.stringify(tenant)},true);
      return <ReturnDesk receipt={${JSON.stringify(checkout)}} ops={ops} canEdit={ops.canManage&&!ops.working&&!ops.refreshRequired}
        today="2026-12-14" onReturned={()=>ops.reload()}/>;
    }
    createRoot(document.getElementById('root')!).render(<Desk/>);
  `},bundle:true,write:false,outfile:'consignment-return-readback.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  let posts=0, reads=0;
  await page.route('**/*',route=>{
    const r=route.request(),url=new URL(r.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',
      body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    if(url.pathname!==path)return route.abort();
    expect(r.headers()['x-tenant-id']).toBe(tenant);
    if(r.method()==='POST'){
      expect(r.postDataJSON()).toMatchObject({kind:'checkout_line_return',data:{...data,reviewed:true}});
      if(++posts===1)return route.fulfill({status:400,json:{error:'Synthetic validation rejected.'}});
      return route.abort('failed');
    }
    expect(r.method()).toBe('GET');
    ++reads;
    if(reads===3)return route.fulfill({status:503,json:{error:'Synthetic read unavailable.'}});
    const row={...saved,data:{...data,recordedByMe:reads===5}};
    return route.fulfill({json:{records:reads===1?[checkout,stock]:[checkout,stock,row],
      nextCursor:null,capabilities:{manager:reads!==4}}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
  const desk=page.getByRole('region',{name:'Original checkout line returns'});
  await desk.getByText('Record one original receipt item return',{exact:true}).click();
  const form=desk.getByRole('form',{name:'Record one original receipt item return'});
  await form.getByLabel('Original receipt item').selectOption('stock');
  await form.getByLabel('Completed external refund reference').fill(data.refundReference);
  await form.getByLabel('Actual external refund date (UTC)').fill(data.returnDate);
  await form.getByLabel('Observed stock disposition').selectOption('quarantine');
  await form.getByLabel('Refund evidence note').fill(data.reason);
  await form.getByRole('checkbox').check();
  const submit=form.getByRole('button',{name:'Record original item return',exact:true});
  await submit.click();
  await expect(desk.getByRole('alert')).toHaveText('Synthetic validation rejected.');
  await expect(submit).toBeEnabled();
  await submit.click();
  const check=desk.getByRole('button',{name:'Check original return',exact:true});
  await expect(check).toBeVisible({timeout:3000});
  await expect(submit).toBeDisabled();
  for(let i=0;i<3;i++){
    await check.click();
    await expect(desk.getByRole('alert')).toContainText('Could not confirm this exact return.');
    await expect(submit).toBeDisabled();
    expect(posts).toBe(2);
  }
  await check.click();
  await expect(desk.getByRole('status')).toContainText('Saved original return original-return.');
  await expect(submit).toBeDisabled();
  expect(reads).toBe(5);
  expect(posts).toBe(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px changing the selected receipt item clears all evidence and a wrong 2xx cannot confirm the return',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41999';
  const tenant='synthetic-return-selection',path='/api/modules/consignment/industry-operations',stamp='2026-12-14T10:00:00Z';
  const checkout={id:'checkout',tenantId:tenant,kind:'recorded_cart',title:'Immutable receipt',status:'recorded',version:1,updatedAt:stamp,
    data:{receiptLines:JSON.stringify([{id:'stock-a',title:'Jacket',sku:'TAG-A',proceedsCents:1101},{id:'stock-b',title:'Boots',sku:'TAG-B',proceedsCents:2202}]),
      tenderReference:'EXTERNAL-SALE',recordedOn:'2026-12-14',externalTaxCents:0}};
  const stock=(id:string,title:string)=>({id,tenantId:tenant,kind:'stock_item',title,status:'sold',version:2,updatedAt:stamp,data:{checkoutReceiptId:'checkout'}});
  const data={checkoutId:'checkout',stockId:'stock-b',expectedVersion:2,originalReference:'EXTERNAL-SALE',refundReference:'REF-B',returnDate:'2026-12-14',
    refundedItemCents:2202,disposition:'quarantine',reason:'Synthetic recorded refund for item B.'};
  const saved={id:'return-b',tenantId:tenant,kind:'checkout_line_return',title:'Original line return',status:'recorded',version:1,updatedAt:stamp,data:{...data,recordedByMe:true}};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import ReturnDesk from './src/components/industry/ConsignmentCheckoutLineReturn';
    import {useIndustryRecords} from './src/components/industry/useIndustryRecords';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    function Desk(){
      const ops=useIndustryRecords('consignment',${JSON.stringify(tenant)},true);
      return <ReturnDesk receipt={${JSON.stringify(checkout)}} ops={ops} canEdit={ops.canManage&&!ops.working&&!ops.refreshRequired}
        today="2026-12-14" onReturned={()=>ops.reload()}/>;
    }
    createRoot(document.getElementById('root')!).render(<Desk/>);
  `},bundle:true,write:false,outfile:'consignment-return-item-selection.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
  let posts=0;
  await page.route('**/*',route=>{
    const r=route.request(),url=new URL(r.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    if(url.pathname!==path)return route.abort();
    expect(r.headers()['x-tenant-id']).toBe(tenant);
    if(r.method()==='POST'){
      posts++;
      expect(r.postDataJSON()).toMatchObject({kind:'checkout_line_return',data:{...data,reviewed:true}});
      return route.fulfill({json:{...saved,id:'wrong-return',data:{...saved.data,stockId:'stock-a'}}});
    }
    return route.fulfill({json:{records:[checkout,stock('stock-a','Jacket'),stock('stock-b','Boots'),...(posts?[saved]:[])],nextCursor:null,capabilities:{manager:true}}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
  const desk=page.getByRole('region',{name:'Original checkout line returns'});
  await desk.getByText('Record one original receipt item return',{exact:true}).click();
  const form=desk.getByRole('form',{name:'Record one original receipt item return'});
  const choose=form.getByLabel('Original receipt item');
  await choose.selectOption('stock-a');
  await form.getByLabel('Original external checkout reference').fill('WRONG-OLD');
  await form.getByLabel('Completed external refund reference').fill('REF-A');
  await form.getByLabel('Actual external refund date (UTC)').fill(data.returnDate);
  await form.getByLabel('Observed stock disposition').selectOption('returned_to_consignor');
  await form.getByLabel('Refund evidence note').fill('Synthetic evidence for item A.');
  await form.getByRole('checkbox').check();
  await choose.selectOption('stock-b');
  await expect(form.getByLabel('Original external checkout reference')).toHaveValue('EXTERNAL-SALE');
  await expect(form.getByLabel('Completed external refund reference')).toHaveValue('');
  await expect(form.getByLabel('Actual external refund date (UTC)')).toHaveValue('');
  await expect(form.getByLabel('Observed stock disposition')).toHaveValue('');
  await expect(form.getByLabel('Refund evidence note')).toHaveValue('');
  await expect(form.getByRole('checkbox')).not.toBeChecked();
  await expect(form.getByLabel('Exact externally refunded item amount (USD)')).toHaveValue('22.02');
  await form.getByLabel('Completed external refund reference').fill(data.refundReference);
  await form.getByLabel('Actual external refund date (UTC)').fill(data.returnDate);
  await form.getByLabel('Observed stock disposition').selectOption(data.disposition);
  await form.getByLabel('Refund evidence note').fill(data.reason);
  await form.getByRole('checkbox').check();
  await form.getByRole('button',{name:'Record original item return'}).click();
  await expect(desk.getByRole('button',{name:'Check original return'})).toBeVisible();
  await expect(choose).toBeDisabled();
  await expect(desk.getByText('Saved original return wrong-return.',{exact:false})).toHaveCount(0);
  await desk.getByRole('button',{name:'Check original return'}).click();
  await expect(desk.getByRole('status')).toContainText('Saved original return return-b.');
  expect(posts).toBe(1);
});
