import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
for(const mode of ['mismatch','lost'] as const)test('390px actual submission receipt is exact after '+mode,async({page})=>{
  const origin='https://permit-record-fixture.invalid',tenant='synthetic-operator';
  const path='/api/modules/permit-warranty/projects/job-a/permits/permit-a/submission-packets';
  const bundle=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {ConstructionSubmissionPacket} from './src/components/industry/ConstructionSubmissionPacket';
    localStorage.setItem('activeTenantId','${tenant}');
    createRoot(document.querySelector('main')!).render(<ConstructionSubmissionPacket tenantId="${tenant}" projectId="job-a" permitId="permit-a" canWrite/>);
  `},bundle:true,write:false,outfile:'permit-filing-receipt.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const day='2026-12-14', docs=[{label:'Site diagram',reference:'MAP-REF'}];
  const packet={id:'packet-a',serial:1,digest:'a'.repeat(64),recordedAt:day+'T01:00:00Z',manifest:{requirements:docs}};
  const receipt={id:'receipt-a',packetId:packet.id,packetDigest:packet.digest,externalReference:'FICTIONAL-FILING',
    submittedOn:day,method:'in_person'};
  const writes:unknown[]=[];
  let saved=false,reads=0;
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});
    expect(request.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===path&&request.method()==='GET'){
      reads++;
      return route.fulfill({json:{review:{requirements:docs,draftVersion:1,missing:[],authority:'Synthetic Authority'},
        packets:[{...packet,receipt:saved?receipt:null}],nextBefore:null}});
    }
    if(url.pathname===path+'/'+packet.id+'/receipt'&&request.method()==='POST'){
      const posted=request.postDataJSON();writes.push(posted);
      expect(posted).toEqual({externalReference:receipt.externalReference,submittedOn:day,method:receipt.method,requestId:expect.any(String)});
      if(mode==='lost'){saved=true;return route.abort('failed');}
      if(writes.length===1)return route.fulfill({json:{receipt:{...receipt,packetDigest:'b'.repeat(64)}}});
      saved=true;
      return route.fulfill({status:201,json:{receipt}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByRole('button',{name:'Version 1 · Internally ready only'}).click();
  const ref=page.getByLabel('Authority receipt reference');
  const date=page.getByLabel('Actual submission date');
  const method=page.getByLabel('How it was submitted');
  await ref.fill(receipt.externalReference);
  await date.fill(day);
  await method.selectOption(receipt.method);
  await page.getByRole('checkbox',{name:/I already submitted this exact version/}).check();
  const send=page.getByRole('button',{name:'Record actual submission receipt'});
  await send.click();
  if(mode==='mismatch'){
    await expect(page.getByRole('alert')).toContainText('Could not verify the exact submission receipt');
    await expect(page.getByRole('status')).toHaveCount(0);
    await expect(ref).toHaveValue(receipt.externalReference);
    await expect(date).toHaveValue(day);
    await expect(method).toHaveValue(receipt.method);
    expect(writes).toHaveLength(1);
    await send.click();
  }
  await expect(page.getByRole('status')).toContainText('Actual submission receipt recorded for version 1. No authority status changed.');
  expect(reads).toBe(2);
  expect(writes).toHaveLength(mode==='lost'?1:2);
  if(mode==='mismatch')expect(writes[1]).toEqual(writes[0]);
});
