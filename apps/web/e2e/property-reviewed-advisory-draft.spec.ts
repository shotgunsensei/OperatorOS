import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
test('390px author freezes independently reviewed draft and opens native ballot',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42095',tenant='synthetic-reviewed-poll';
  const root='/api/modules/hoa-property-management/advisory-polls';
  const officers=Array.from({length:5},(_,i)=>({id:'officer-'+i,name:'Fixture officer '+i}));
  const choices=[{id:'choice-a',label:'Morning'},{id:'choice-b',label:'Evening'}];
  const source={id:'draft-1',version:2,status:'reviewed',question:'Which maintenance window should we explore?',choices,officerIds:officers.map(o=>o.id),
    reviewerId:officers[1].id,digest:'a'.repeat(64),canEdit:true,canReview:false,canFreeze:true};
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Desk from './src/components/industry/PropertyAdvisoryPolls';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Desk tenantId={${JSON.stringify(tenant)}}/>);
  `},bundle:true,write:false,outfile:'reviewed-poll.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  let frozen=false,writes=0,governanceReads=0;
  const after={...source,status:'frozen',version:3,canEdit:false,canFreeze:false};
  const poll={id:source.id,question:source.question,choices,status:'open',result:null};
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    // The optional private review route is default-off for these native ballot/return fixtures.
    if(url.pathname==='/api/modules/hoa-property-management/governance-review/advisory/'+source.id){expect(req.method()).toBe('GET');expect(url.search).toBe('');governanceReads++;return route.fulfill({status:404,headers:{'cache-control':'no-store'},json:{error:'Not found'}});}
    if(url.pathname===root)return route.fulfill({json:{polls:frozen?[poll]:[],officers}});
    if(url.pathname===root+'/drafts')return route.fulfill({json:{drafts:[frozen?after:source]}});
    if(url.pathname===root+'/drafts/'+source.id+'/freeze'&&req.method()==='PUT'){
      writes++;expect(req.postDataJSON()).toEqual({expectedVersion:2,digest:source.digest,advisoryOnlyConfirmed:true});
      frozen=true;return route.fulfill({json:{draft:after,poll}});
    }
    if(url.pathname===root+'/'+source.id)return route.fulfill({json:{poll,canVote:true,canClose:true,submitted:false}});
    throw Error('Unexpected '+req.method()+' '+url.pathname);
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
  await page.getByText('Reviewed advisory poll drafts',{exact:true}).click();
  await page.getByRole('button',{name:'Load reviewed drafts'}).click();
  await page.getByLabel('Open reviewed draft').selectOption(source.id);
  await page.getByLabel('I reviewed the exact nonbinding question, choices and proposed eligible roster.').check();
  await page.getByRole('button',{name:'Open reviewed poll'}).click();
  await expect(page.getByText('Reviewed advisory poll opened and eligibility frozen.')).toBeVisible();
  await page.getByLabel('Open eligible poll').selectOption(source.id);
  await expect(page.getByText('Open. No participation totals or results are available before closure.')).toBeVisible();
  await expect(page.getByRole('button',{name:'Submit advisory response'})).toBeVisible();
  await expect.poll(()=>governanceReads).toBeGreaterThan(0);await expect(page.getByRole('button',{name:'Nonbinding eligibility and policy review'})).toHaveCount(0);expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});


test('390px independent advisory reviewer returns exact draft for correction without opening a poll',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42095',tenant='synthetic-reviewed-poll';
  const root='/api/modules/hoa-property-management/advisory-polls';
  const officers=Array.from({length:5},(_,i)=>({id:'officer-'+i,name:'Fixture officer '+i}));
  const choices=[{id:'choice-a',label:'Morning'},{id:'choice-b',label:'Evening'}],reason='Clarify the requested nonbinding maintenance options.';
  const source={id:'draft-1',version:1,status:'draft',question:'Which maintenance window should we explore?',choices,officerIds:officers.map(o=>o.id),
    reviewerId:officers[1].id,digest:'a'.repeat(64),canEdit:false,canReview:true,canFreeze:false};
  const after={...source,status:'returned',version:2,canReview:false,returnReason:reason};
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Desk from './src/components/industry/PropertyAdvisoryPolls';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Desk tenantId={${JSON.stringify(tenant)}}/>);
  `},bundle:true,write:false,outfile:'reviewed-poll.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
  let writes=0,governanceReads=0;
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    // The optional private review route is default-off for these native ballot/return fixtures.
    if(url.pathname==='/api/modules/hoa-property-management/governance-review/advisory/'+source.id){expect(req.method()).toBe('GET');expect(url.search).toBe('');governanceReads++;return route.fulfill({status:404,headers:{'cache-control':'no-store'},json:{error:'Not found'}});}
    if(url.pathname===root)return route.fulfill({json:{polls:[],officers}});
    if(url.pathname===root+'/drafts')return route.fulfill({json:{drafts:[writes?after:source]}});
    if(url.pathname===root+'/drafts/'+source.id+'/return'&&req.method()==='PUT'){
      writes++;expect(req.postDataJSON()).toEqual({expectedVersion:1,digest:source.digest,reason,advisoryOnlyConfirmed:true});
      if(writes===1)return route.abort('failed');
      return route.fulfill({json:after});
    }
    throw Error('Unexpected '+req.method()+' '+url.pathname);
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
  await page.getByText('Reviewed advisory poll drafts',{exact:true}).click();
  await page.getByRole('button',{name:'Load reviewed drafts'}).click();await page.getByLabel('Open reviewed draft').selectOption(source.id);
  await page.getByLabel('Correction direction (internal only)').fill(reason);
  await page.getByLabel('I reviewed the exact nonbinding question, choices and proposed eligible roster.').check();
  await page.getByRole('button',{name:'Return exact draft for correction'}).click();
  await page.getByRole('button',{name:'Retry exact draft operation'}).click();
  await expect(page.getByText('Exact draft returned for correction. No poll is open.')).toBeVisible();
  await expect(page.getByText('Correction requested: '+reason)).toBeVisible();
  await expect(page.getByRole('button',{name:'Open reviewed poll'})).toHaveCount(0);
  await expect.poll(()=>governanceReads).toBeGreaterThan(0);await expect(page.getByRole('button',{name:'Nonbinding eligibility and policy review'})).toHaveCount(0);expect(writes).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
