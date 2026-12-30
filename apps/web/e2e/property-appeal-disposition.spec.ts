import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
test('390px independent reviewer records disposition of an exact retained appeal and opens native outcome',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42094',tenant='synthetic-appeal';
  const root='/api/modules/hoa-property-management/issue-cure';
  const unit={id:'unit-1',name:'Unit 1'};
  const issue={id:'issue-1',unitId:unit.id,title:'Guard rail observation',dueOn:'2026-12-30',revision:4,status:'routed',
    summary:'Synthetic private concern',digest:'a'.repeat(64),evidence:[{id:'appeal-1',order:1,kind:'appeal_record',sourceRef:'APPEAL-001',notes:'Disputed observation.'}]};
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Desk from './src/components/industry/PropertyIssueCureDesk';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Desk tenantId={${JSON.stringify(tenant)}}/>);
  `},bundle:true,write:false,outfile:'appeal.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  let saved=false,writes=0,governanceReads=0;
  const reason='No reliable post-repair measurement was provided.';
  const receipt={issueId:issue.id,unitId:unit.id,revision:issue.revision,appealEvidenceId:'appeal-1',appealEvidenceDigest:'b'.repeat(64),
    reviewDigest:issue.digest,resolutionHash:'c'.repeat(64),outcome:'insufficient_evidence'};
  const result=()=>({...issue,status:'reviewed',outcome:receipt.outcome,resolutionReason:reason,resolutionHash:receipt.resolutionHash});
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    // Optional governance review must stay hidden when the exact source capability is unavailable.
    if(url.pathname==='/api/modules/hoa-property-management/governance-review/hearing/'+issue.id){expect(req.method()).toBe('GET');expect(url.search).toBe('');governanceReads++;return route.fulfill({status:404,headers:{'cache-control':'no-store'},json:{error:'Not found'}});}
    if(url.pathname===root+'/routing-options')return route.fulfill({json:{units:[unit],officers:[]}});
    if(url.pathname===root)return route.fulfill({json:{issues:[saved?result():issue]}});
    if(url.pathname===root+'/'+issue.id)return route.fulfill({json:{current:saved?result():issue,canRoute:false,canAdd:false,canResolve:!saved,...(saved?{appealDisposition:receipt}:{})}});
    if(url.pathname===root+'/'+issue.id+'/appeal-disposition'&&req.method()==='PUT'){
      writes++;expect(req.postDataJSON()).toEqual({revision:issue.revision,digest:issue.digest,appealEvidenceId:'appeal-1',
        outcome:'insufficient_evidence',reason,internalOnlyConfirmed:true});
      saved=true;return route.fulfill({json:{issue:result(),appealDisposition:receipt}});
    }
    throw Error('Unexpected '+req.method()+' '+url.pathname);
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
  await page.getByLabel('Open existing issue').selectOption(issue.id);
  const desk=page.getByRole('form',{name:'Independent internal appeal disposition'});
  await desk.getByLabel('Recorded appeal evidence').selectOption('appeal-1');
  await desk.getByLabel('Internal appeal disposition').selectOption('insufficient_evidence');
  await desk.getByLabel('Independent disposition reason').fill(reason);
  await desk.getByLabel('I independently reviewed the exact appeal and all current evidence. Internal only; no enforcement.').check();
  await desk.getByRole('button',{name:'Record internal appeal disposition'}).click();
  await expect(page.getByText('Independent internal appeal disposition recorded.')).toBeVisible();
  await expect(page.getByText(/Recorded appeal disposition: APPEAL-001/)).toBeVisible();
  await expect(desk).toHaveCount(0);await expect.poll(()=>governanceReads).toBeGreaterThan(0);await expect(page.getByRole('button',{name:'Private hearing and cure record'})).toHaveCount(0);expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
