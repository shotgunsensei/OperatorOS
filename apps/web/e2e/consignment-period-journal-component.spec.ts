import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
test('Consignment native period journal reviews and downloads exact dates on desktop and phone without writing',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42644',tenant='synthetic-period-tenant',path='/api/modules/consignment/industry-operations/period-journal';
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import Journal from './src/components/industry/ConsignmentPeriodJournal';localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});createRoot(document.getElementById('root')!).render(<Journal tenantId=${JSON.stringify(tenant)}/>);`},bundle:true,write:false,outfile:'period-journal.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
  const totals={sales:3,returns:1,saleBasisCents:13601,externalTaxCents:200,drawerLinkedCashCents:3200,unlinkedCashCents:600,externalCardCents:10001,refundCents:10001,refundCashCents:0,refundCardCents:0,refundCreditCents:0,refundUnknownCents:10001,consignorReversalCents:6001,shopReversalCents:4000};
  const digest='a'.repeat(64);let csvCalls=0;
  await page.route('**/*',r=>{
    const req=r.request(),u=new URL(req.url());if(u.origin!==origin)return r.abort();
    if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.method()).toBe('GET');expect(req.headers()['x-tenant-id']).toBe(tenant);
    const from=u.searchParams.get('from'),through=u.searchParams.get('through');
    if(u.pathname===path)return r.fulfill({json:{from,through,digest,totals}});
    expect(u.pathname).toBe(path+'.csv');expect(u.searchParams.get('digest')).toBe(digest);csvCalls++;
    if(csvCalls===2)return r.fulfill({status:409,json:{error:'Exact evidence changed. No partial journal.'}});
    return r.fulfill({headers:{'content-type':'text/csv; charset=utf-8','x-consignment-journal-digest':digest},body:`kind,from_utc,through_utc,journal_sha256,source_id\r\nwindow,${from},${through},${digest},\r\n`});
  });
  await page.setViewportSize({width:1440,height:1000});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
  const desk=page.getByRole('region',{name:'Native sales and outside returns journal'});
  await desk.getByRole('button',{name:'Review exact native period'}).click();await expect(desk.getByText('Verified native records for this window')).toBeVisible();
  await expect(desk.getByText('Unresolved refund medium')).toBeVisible();await expect(desk.getByText('Recorded item sale basis')).toBeVisible();
  const download=page.waitForEvent('download');await desk.getByRole('button',{name:'Download verified native period CSV'}).click();expect((await download).suggestedFilename()).toMatch(/^native-consignment-.*\.csv$/);
  await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await desk.getByLabel('From UTC').fill('2026-01-01');await expect(desk.getByRole('button',{name:'Download verified native period CSV'})).toHaveCount(0);
  await desk.getByLabel('Through UTC').fill('2026-01-02');await desk.getByRole('button',{name:'Review exact native period'}).click();
  await desk.getByRole('button',{name:'Download verified native period CSV'}).click();await expect(desk.getByRole('alert')).toContainText('Exact evidence changed');
  await expect(desk.getByRole('button',{name:'Download verified native period CSV'})).toHaveCount(0);expect(csvCalls).toBe(2);
});
