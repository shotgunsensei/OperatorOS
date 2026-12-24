import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('consignment document withholds a wrong archive or stock snapshot at phone width',async({page})=>{
  const origin='http://127.0.0.1:41981',tenant='synthetic-consignment-document';
  const id='selected-archive',endpoint='/api/modules/consignment/industry-operations/consignor-document-preview/'+id;
  const rows=[{id,tenantId:tenant,version:2,kind:'period_statement',status:'closed',title:'Internal fixture',
    data:{month:'2026-11',consignorTitle:'Fixture consignor',sourceDigest:'c'.repeat(64),periodStart:'2026-11-01',periodThrough:'2026-11-30',openingCents:0,salePayableCents:1500,recordedPaidCents:0,recordedReturnCents:0,adjustmentCents:0,closingCents:1500},updatedAt:'2026-12-14T12:00:00.000Z'}];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import ConsignmentDocumentPreview from './src/components/industry/ConsignmentDocumentPreview';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ConsignmentDocumentPreview
      tenantId={${JSON.stringify(tenant)}} statements={${JSON.stringify(rows)}} />);
  `},bundle:true,write:false,outfile:'consignment-document-scope-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  const snapshot='a'.repeat(64);
  let reply:'wrong-archive'|'current'|'wrong-snapshot'='wrong-archive';
  const requests:string[]=[];
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname!==endpoint)return route.abort();
    expect(route.request().method()).toBe('GET');
    expect(route.request().headers()['x-tenant-id']).toBe(tenant);
    const offset=Number(url.searchParams.get('offset'));
    requests.push(url.search);
    const foreign=reply==='wrong-archive';
    return route.fulfill({json:{
      scope:{statementId:foreign?'other-archive':id,version:2,offset},
      statement:{month:'2026-11',periodStart:'2026-11-01',periodThrough:'2026-11-30',
        name:foreign?'Wrong archive fixture':'Fixture consignor',
        openingCents:0,salePayableCents:1500,recordedPaidCents:0,recordedReturnCents:0,adjustmentCents:0,closingCents:1500},
      archiveProof:{verified:true,sourceDigest:'c'.repeat(64),totalSources:1},
      inventory:{asOf:'2026-12-14',knownActive:26,omitted:0,nextOffset:offset===0?25:null,
        snapshot:reply==='wrong-snapshot'?'b'.repeat(64):snapshot,
        lines:Array.from({length:offset?1:25},(_,n)=>({sku:null,stage:'On floor',askingCents:3199,
          label:offset?'Unverified stock fixture':'Approved stock '+(n+1)}))},
    }});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  const js=bundle.outputFiles.find(f=>f.path.endsWith('.js'));
  if(!js)throw Error('Missing consignment component fixture');
  await page.addScriptTag({content:js.text});
  await page.getByText('Preview a consignor-facing statement',{exact:true}).click();
  const form=page.getByRole('form',{name:'Choose consignor document'});
  await form.getByLabel('Closed statement for document').selectOption(id);
  const preview=form.getByRole('button',{name:'Preview statement and stock'});
  const doc=page.getByRole('article',{name:'Consignor statement document preview'});
  const invalid=page.getByRole('alert').filter({hasText:'did not match the selected statement and stock page'});
  await preview.click();
  await expect(invalid).toBeVisible();
  await expect(doc).toHaveCount(0);
  await expect(page.getByText('Wrong archive fixture',{exact:true})).toHaveCount(0);

  reply='current';
  await preview.click();
  await expect(doc.getByRole('heading',{name:'Fixture consignor',exact:true})).toBeVisible();
  await expect(doc.getByText('Balance at period close: $15.00',{exact:true})).toBeVisible();
  await expect(doc.getByRole('listitem').filter({hasText:'Approved stock 25'})).toBeVisible();

  reply='wrong-snapshot';
  await doc.getByRole('button',{name:'Next stock items',exact:true}).click();
  await expect(invalid).toBeVisible();
  await expect(doc).toHaveCount(0);
  await expect(page.getByText('Unverified stock fixture',{exact:false})).toHaveCount(0);
  expect(requests).toEqual(['?version=2&offset=0','?version=2&offset=0','?version=2&offset=25&snapshot='+snapshot]);
});
