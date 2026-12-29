import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

for(const scenario of ['saved','different','missing','denied'] as const){
  test('390px vendor work proof verifies '+scenario+' evidence without replaying the write',async({page})=>{
    const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42088',tenant='synthetic-exact-proof';
    const root='/api/modules/hoa-property-management/vendor-work';
    const work={id:'assignment-a',instructions:'Inspect the exterior latch only.',proof:null,state:'dispatched'};
    const proof='The exterior latch cycled correctly during my inspection.';
    const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';import {createRoot} from 'react-dom/client';
      import Work from './src/components/industry/PropertyVendorWork';
      localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
      createRoot(document.getElementById('root')!).render(<Work tenantId={${JSON.stringify(tenant)}} mode="vendor"/>);
    `},bundle:true,write:false,outfile:'vendor-proof.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
      define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
      alias:{'@':resolve(web,'src')}});
    let reads=0;const writes:unknown[]=[];
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
      expect(request.headers()['x-tenant-id']).toBe(tenant);
      if(url.pathname===root+'/mine'&&request.method()==='GET'){
        reads++;
        const found={...work,proof:scenario==='different'?'A different original submitted observation.':proof,
          proofAt:'2026-12-16T08:00:09.000Z',state:'proof_submitted'};
        if(!writes.length)return route.fulfill({json:{work:[work]}});
        return route.fulfill({json:{work:scenario==='missing'?[]:[found]}});
      }
      if(url.pathname===root+'/assignment-a/proof'&&request.method()==='PUT'){
        writes.push(request.postDataJSON());
        if(scenario==='denied')return route.fulfill({status:403,json:{error:'Access removed'}});
        if(scenario==='different')return route.fulfill({json:{...work,id:'foreign-assignment',proof,
          proofAt:'2026-12-16T08:00:09.000Z',state:'proof_submitted'}});
        return route.abort('failed');
      }
      throw Error('Unexpected '+request.method()+' '+url.pathname);
    });
    await page.setViewportSize({width:390,height:844});await page.goto(origin);
    await page.addScriptTag({content:code.outputFiles[0].text});
    const desk=page.getByRole('region',{name:'Your assigned vendor work'});
    const evidence=desk.getByLabel('Completion proof',{exact:true});
    const submit=desk.getByRole('button',{name:'Submit completion proof'});
    await evidence.fill(proof);
    await submit.click();
    if(scenario==='saved'){
      await expect(desk.getByText('Confirmed the original completion proof was saved.')).toBeVisible();
      await expect(desk.getByText(proof,{exact:false})).toBeVisible();
      await expect(submit).toHaveCount(0);
    }else if(scenario==='denied'){
      await expect(desk.getByRole('alert')).toContainText('You no longer have access');
      await expect(desk.getByText(work.instructions)).toHaveCount(0);
    }else{
      await expect(desk.getByRole('alert')).toContainText('Could not verify the original completion proof');
      await expect(desk.getByText(/proof was saved|Completion proof saved/)).toHaveCount(0);
      await expect(desk.getByText('Completion proof: '+proof,{exact:true})).toHaveCount(0);
      if(scenario==='missing')await expect(desk.getByText(work.instructions)).toHaveCount(0);
      else {
        await expect(submit).toBeDisabled();
        await expect(evidence).toHaveValue(proof);
        await expect(desk.getByText(/foreign-assignment/)).toHaveCount(0);
      }
    }
    expect(writes).toEqual([{proof}]);
    expect(reads).toBe(scenario==='denied'?1:2);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
}

test('390px property manager verifies the original dispatch without sending another assignment',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42088',tenant='synthetic-exact-dispatch';
  const root='/api/modules/hoa-property-management/vendor-work';
  const instructions='Inspect the outside latch only; report its condition.';
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Work from './src/components/industry/PropertyVendorWork';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Work tenantId={${JSON.stringify(tenant)}} mode="manager"/>);
  `},bundle:true,write:false,outfile:'vendor-dispatch.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  let writes=0,reads=0;
  let saved:Record<string,unknown>|undefined;
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(request.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===root+'/routing-options'&&request.method()==='GET')return route.fulfill({json:{
      units:[{id:'unit-exact',name:'Unit 21'}],vendors:[{id:'vendor-exact',name:'Fixture repairs'}]}});
    if(url.pathname===root+'/routing'&&request.method()==='GET'){
      reads++;
      return route.fulfill({json:{work:!saved?[]:reads===2?[{...saved,vendorId:'other-vendor'}]:[saved]}});
    }
    if(url.pathname.startsWith(root+'/')&&request.method()==='PUT'){
      writes++;
      const command=request.postDataJSON();
      expect(command).toEqual({unitId:'unit-exact',vendorId:'vendor-exact',instructions});
      saved={id:url.pathname.split('/').at(-1),...command,state:'dispatched',revokedAt:null,proof:null,dispatchedAt:'2026-12-17T02:00:00.000Z'};
      return route.fulfill({status:201,json:{...saved,vendorId:'other-vendor'}});
    }
    throw Error('Unexpected '+request.method()+' '+url.pathname);
  });
  await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
  const desk=page.getByRole('region',{name:'Dispatch vendor work'});
  await desk.getByLabel('Property unit').selectOption({label:'Unit 21'});
  await desk.getByLabel('Authorized vendor account').selectOption({label:'Fixture repairs'});
  await desk.getByLabel('Vendor instructions').fill(instructions);
  await desk.getByRole('button',{name:'Dispatch privately'}).click();
  const check=desk.getByRole('button',{name:'Check original dispatch'});
  await expect(check).toBeVisible();
  await expect(desk.getByText('Work dispatched privately.')).toHaveCount(0);
  expect(reads).toBe(1);
  await check.click();
  await expect(desk.getByRole('alert')).toContainText('Could not verify the original dispatch');
  await expect(desk.getByLabel('Vendor instructions')).toHaveValue(instructions);
  await expect(desk.getByRole('article')).toHaveCount(0);
  await check.click();
  await expect(desk.getByText('Confirmed the original private dispatch.')).toBeVisible();
  await expect(desk.getByRole('article',{name:'Work '+saved?.id})).toBeVisible();
  await desk.getByLabel('Vendor instructions').fill('Leave this unsent follow-up draft intact.');
  const queue=desk.getByRole('combobox',{name:'Work queue'});
  await queue.selectOption('proof_submitted');
  await expect(desk.getByText('No loaded assignments match this queue.')).toBeVisible();
  await expect(desk.getByRole('article')).toHaveCount(0);
  await queue.selectOption('dispatched');
  await expect(desk.getByRole('article',{name:'Work '+saved?.id})).toBeVisible();
  await expect(desk.getByLabel('Vendor instructions')).toHaveValue('Leave this unsent follow-up draft intact.');
  expect(reads).toBe(3);expect(writes).toBe(1);
});

for(const scenario of ['saved','wrong-vendor','refresh-revoked','denied'] as const){
  test('390px manager reconciles '+scenario+' revocation without replaying it',async({page})=>{
    const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42088',tenant='synthetic-exact-revoke';
    const root='/api/modules/hoa-property-management/vendor-work',at='2026-12-17T02:00:00.000Z';
    const original={id:'job-a',unitId:'unit-a',vendorId:'vendor-a',instructions:'Inspect the outside latch only.',
      state:'dispatched',proof:null,proofDigest:null,dispatchedAt:at,revokedAt:null};
    const revoked={...original,revokedAt:'2026-12-17T03:00:00.000Z'};
    const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';import {createRoot} from 'react-dom/client';
      import Work from './src/components/industry/PropertyVendorWork';
      localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
      createRoot(document.getElementById('root')!).render(<Work tenantId={${JSON.stringify(tenant)}} mode="manager"/>);
    `},bundle:true,write:false,outfile:'vendor-revoke.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
      define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
      alias:{'@':resolve(web,'src')}});
    let reads=0,writes=0;
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
      expect(request.headers()['x-tenant-id']).toBe(tenant);
      if(url.pathname===root+'/routing-options')return route.fulfill({json:{units:[],vendors:[]}});
      if(url.pathname===root+'/routing'&&request.method()==='GET'){
        reads++;
        if(reads===1)return route.fulfill({json:{work:[original]}});
        if(scenario==='denied')return route.fulfill({status:403,json:{error:'Access removed'}});
        return route.fulfill({json:{work:[(scenario==='wrong-vendor'||scenario==='refresh-revoked')&&reads===2?{...revoked,vendorId:'other-vendor'}:revoked]}});
      }
      if(url.pathname===root+'/job-a/revoke'&&request.method()==='PUT'){
        writes++;expect(request.postDataJSON()).toEqual({});
        if(scenario==='wrong-vendor'||scenario==='refresh-revoked')return route.fulfill({json:{...revoked,vendorId:'other-vendor'}});
        return route.abort('failed');
      }
      throw Error('Unexpected '+request.method()+' '+url.pathname);
    });
    await page.setViewportSize({width:390,height:844});await page.goto(origin);
    await page.addScriptTag({content:code.outputFiles[0].text});
    const desk=page.getByRole('region',{name:'Dispatch vendor work'});
    const job=desk.getByRole('article',{name:'Work job-a'});
    await job.getByText('Revoke vendor access',{exact:true}).click();
    await job.getByRole('button',{name:'Confirm revocation'}).click();
    if(scenario==='saved'){
      await expect(desk.getByText('Confirmed vendor access was revoked. Work history is retained.')).toBeVisible();
      await expect(job.getByText('Vendor access revoked',{exact:true})).toBeVisible();
      await expect(job.getByText(original.instructions)).toBeVisible();
    }else if(scenario==='denied'){
      await expect(desk.getByRole('alert')).toContainText('You no longer have access');
      await expect(job).toHaveCount(0);
    }else{
      await expect(desk.getByRole('alert')).toContainText('Could not confirm the original revocation');
      await expect(job.getByRole('button',{name:'Confirm revocation'})).toBeDisabled();
      await expect(desk.getByText('Vendor access revoked',{exact:true})).toHaveCount(0);
      if(scenario==='refresh-revoked'){
        await desk.getByRole('button',{name:'Refresh work',exact:true}).click();
        const recovery=desk.getByRole('region',{name:'Unconfirmed vendor revocations'});
        await expect(job.getByText('Revocation not yet verified', {exact:true})).toBeVisible();
        await expect(job.getByRole('button',{name:'Confirm revocation'})).toHaveCount(0);
        await recovery.getByRole('button',{name:'Check saved revocation for job-a'}).click();
        await expect(recovery).toHaveCount(0);
      }else{
        await job.getByRole('button',{name:'Check saved revocation'}).click();
      }
      await expect(desk.getByText('Confirmed vendor access was revoked. Work history is retained.')).toBeVisible();
      await expect(job.getByRole('button',{name:'Check saved revocation'})).toHaveCount(0);
    }
    expect(reads).toBe(scenario==='refresh-revoked'?4:scenario==='wrong-vendor'?3:2);expect(writes).toBe(1);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
}

test('390px manager verifies exact vendor acceptance without accepting twice',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42088',tenant='synthetic-exact-acceptance';
  const root='/api/modules/hoa-property-management/vendor-work';
  const original={id:'job-a',unitId:'unit-a',vendorId:'vendor-a',instructions:'Inspect the exterior latch.',
    state:'proof_submitted',proof:'Exterior latch cycled cleanly.',proofDigest:'d'.repeat(64),
    dispatchedAt:'2026-12-17T02:00:00.000Z',proofAt:'2026-12-17T03:00:00.000Z',revokedAt:null};
  const accepted={...original,state:'accepted',acceptedAt:'2026-12-17T04:00:00.000Z'};
  const swapped={...accepted,vendorId:'different-vendor',proof:'Unrelated completion proof.'};
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Work from './src/components/industry/PropertyVendorWork';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Work tenantId={${JSON.stringify(tenant)}} mode="manager"/>);
  `},bundle:true,write:false,outfile:'vendor-acceptance.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  let reads=0;const writes:unknown[]=[];
  await page.route('**/*',route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(request.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===root+'/routing-options')return route.fulfill({json:{units:[],vendors:[]}});
    if(url.pathname===root+'/routing'&&request.method()==='GET'){
      reads++;
      return route.fulfill({json:{work:[reads===1?original:reads===2?swapped:accepted]}});
    }
    if(url.pathname===root+'/job-a/accept'&&request.method()==='PUT'){
      writes.push(request.postDataJSON());return route.fulfill({json:swapped});
    }
    throw Error('Unexpected '+request.method()+' '+url.pathname);
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:code.outputFiles[0].text});
  const desk=page.getByRole('region',{name:'Dispatch vendor work'});
  const accept=desk.getByRole('button',{name:'Accept reviewed work'});
  await accept.click();
  await expect(desk.getByRole('alert')).toContainText('Could not verify this exact vendor acceptance.');
  await expect(accept).toBeDisabled();
  await expect(desk.getByText('Unrelated completion proof.',{exact:false})).toHaveCount(0);
  await expect(desk.getByText('Reviewed work accepted.',{exact:true})).toHaveCount(0);
  await desk.getByRole('button',{name:'Check saved acceptance for job-a'}).click();
  await expect(desk.getByText('Verified the original reviewed work was accepted.')).toBeVisible();
  await expect(desk.getByRole('article',{name:'Work job-a'}).getByText('Accepted',{exact:true})).toBeVisible();
  await expect(desk.getByRole('region',{name:'Unconfirmed vendor acceptances'})).toHaveCount(0);
  expect(reads).toBe(3);expect(writes).toEqual([{proofDigest:original.proofDigest}]);
});


test('390px manager returns exact vendor proof for new corrective work and recovers without redispatch',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42088',tenant='synthetic-correction',root='/api/modules/hoa-property-management/vendor-work';
 const original={id:randomUUID(),unitId:randomUUID(),vendorId:randomUUID(),instructions:'Inspect the exterior latch only.',proof:'The first inspection lacked an alignment measurement.',proofAt:'2026-12-28T12:00:00Z',dispatchedAt:'2026-12-28T11:00:00Z',acceptedAt:null,revokedAt:null,state:'proof_submitted',proofDigest:'a'.repeat(64)};
 const instructions='Measure the exterior latch alignment and retain the result.',at='2026-12-28T13:00:00Z';
 const hash=createHash('sha256').update(JSON.stringify(['hoa-vendor-proof-correction-v1',tenant,original.id,original.proofDigest])).digest('hex'),id=`${hash.slice(0,8)}-${hash.slice(8,12)}-8${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
 const prior={...original,revokedAt:at},replacement={...original,id,instructions,proof:null,proofAt:null,proofDigest:null,dispatchedAt:at,state:'dispatched'};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import Work from './src/components/industry/PropertyVendorWork';localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});createRoot(document.getElementById('root')!).render(<Work tenantId={${JSON.stringify(tenant)}} mode="manager"/>);`},bundle:true,write:false,outfile:'vendor-correction.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
 let writes=0,checks=0;await page.route('**/*',async route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
 if(url.pathname===root+'/routing')return route.fulfill({json:{work:[original]}});if(url.pathname===root+'/routing-options')return route.fulfill({json:{units:[],vendors:[]}});
 if(url.pathname===root+'/'+original.id+'/return-proof'&&req.method()==='PUT'){writes++;expect(req.postDataJSON()).toEqual({proofDigest:original.proofDigest,instructions,internalOnlyConfirmed:true});return route.abort('failed');}
 if(url.pathname===root+'/'+original.id+'/return-proof/recover'&&req.method()==='POST'){checks++;return route.fulfill({json:{prior,replacement}});}return route.fulfill({status:404,json:{}});});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 const card=page.getByRole('article',{name:'Work '+original.id});await card.getByText('Return proof for corrected work',{exact:true}).click();const form=card.getByRole('form',{name:'Return exact vendor proof for corrective work'});
 await form.getByLabel('Corrected sanitized work instructions').fill(instructions);await form.getByRole('checkbox').check();await form.getByRole('button',{name:'Return proof and assign corrective work'}).click();await expect(page.getByRole('alert')).toContainText('Could not confirm');
 await page.getByRole('button',{name:'Check saved proof correction'}).click();await expect(page.getByText('Original proof retained; previous access revoked and corrective work assigned privately. No notice sent.')).toBeVisible();
 await expect(page.getByRole('article',{name:'Work '+id}).getByText(instructions)).toBeVisible();await expect(card.getByText(original.proof,{exact:false})).toBeVisible();expect(writes).toBe(1);expect(checks).toBe(1);
});

test('390px manager independently reviews exact vendor completion cohort and recovers without another acceptance',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42088',tenant='synthetic-reviewed-work-cohort',root='/api/modules/hoa-property-management/vendor-work';
  const original=[1,2].map(n=>({id:'job-'+n,unitId:'unit-a',vendorId:'vendor-a',instructions:'Inspect actual work '+n,proof:'Separate physical evidence '+n,
    state:'proof_submitted',revokedAt:null,dispatchedAt:'2026-12-17T02:00:00.000Z',proofAt:'2026-12-17T03:00:00.000Z',proofDigest:String(n).repeat(64)}));
  const accepted=original.map(row=>({...row,state:'accepted',acceptedAt:'2026-12-17T04:00:00.000Z'}));
  const command={reviewedWork:original.map(row=>({jobId:row.id,proofDigest:row.proofDigest})),eachProofReviewed:true};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import{createRoot}from 'react-dom/client';import Work from './src/components/industry/PropertyVendorWork';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});createRoot(document.getElementById('root')!).render(<Work tenantId={${JSON.stringify(tenant)}} mode="manager"/>);
  `},bundle:true,write:false,outfile:'vendor-cohort.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
  let writes=0,reads=0;
  await page.route('**/*',async route=>{
    const r=route.request(),url=new URL(r.url());if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(r.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===root+'/routing')return route.fulfill({json:{work:original}});
    if(url.pathname===root+'/routing-options')return route.fulfill({json:{units:[],vendors:[]}});
    if(url.pathname===root+'/acceptance-cohort'&&r.method()==='PUT'){writes++;expect(r.postDataJSON()).toEqual(command);return route.abort('failed');}
    if(url.pathname===root+'/acceptance-cohort/recover'&&r.method()==='POST'){reads++;expect(r.postDataJSON()).toEqual(command);return route.fulfill({json:{work:accepted}});}
    throw Error('Unexpected '+r.method()+' '+url.pathname);
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
  const desk=page.getByRole('region',{name:'Dispatch vendor work'});
  for(const row of original)await desk.getByRole('article',{name:'Work '+row.id}).getByLabel('I reviewed this exact proof for the acceptance cohort').check();
  await desk.getByLabel('I verified every selected proof against its assignment.').check();
  await desk.getByRole('button',{name:'Accept selected reviewed vendor work'}).click();
  await desk.getByRole('button',{name:'Check saved vendor acceptance cohort'}).click();
  await expect(desk.getByText('Verified the original reviewed work cohort was accepted. No new acceptance sent.')).toBeVisible();
  expect(writes).toBe(1);expect(reads).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
