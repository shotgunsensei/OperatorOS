import { expect,test,type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname,resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

type SealOutcome='normal'|'lost'|'wrong-proof'|'wrong-summary'|'wrong-direct-recovered'|'refused';

test('Phone manager seals service staffing evidence without treating missing arrival as no-show',async({page})=>{
  await checkStaffingSeal(page,'normal');
});

for(const outcome of ['lost','wrong-proof','wrong-summary','wrong-direct-recovered','refused'] as const){
  test('Phone manager checks an uncertain or refused staffing seal ('+outcome+')',async({page})=>{
    await checkStaffingSeal(page,outcome);
  });
}

async function checkStaffingSeal(page:Page,recovery:SealOutcome){
  const origin='http://127.0.0.1:41963',tenant='church-staffing-closeout-synthetic';
  const path='/api/modules/church-ops/industry-operations';
  const service={id:'held',tenantId:tenant,kind:'service',status:'completed',version:4,title:'Sunday closeout',
    data:{date:'2027-12-05',time:'10:00',location:'Fixture'},updatedAt:'2027-12-05T15:00:00Z'};
  const summary={serviceId:service.id,serviceVersion:4,title:service.title,date:'2027-12-05',time:'10:00',
    closedAt:'2027-12-05T15:00:00Z',archiveId:'original-archive',orphanedReceiptCount:0,rows:[
      {roleId:'av',roleVersion:3,role:'Sound desk',state:'matched-arrival',arrivalId:'actual-arrival'},
      {roleId:'room',roleVersion:3,role:'Stage manager',state:'no-arrival-record',arrivalId:null},
    ]};
  const digest='f'.repeat(64),final={id:'sealed-staffing',summary,digest:'e'.repeat(64),sealedAt:'2027-12-05T15:01:00Z'};
  const wrongSummary={...final,summary:{...summary,rows:[
    summary.rows[0],{...summary.rows[1],state:'matched-arrival',arrivalId:'unrelated-arrival'},
  ]}};
  let saved=false,commits=0,ownerReads=0,recoveryReads=0;
  const writes:unknown[]=[];
  const owner={linkId:'active-roster-link',linkVersion:2,rosterVersion:3,name:'Synthetic AV lead',team:'Audio'};
  const basis={closeoutId:final.id,closeoutDigest:final.digest,roleId:'room',roleVersion:3};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Church from './src/components/industry/ChurchOperations';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenant)}} canWrite />);
  `},bundle:true,write:false,outfile:'church-staff-close-review.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path&&route.request().method()==='GET')
      return route.fulfill({json:{records:[service],nextCursor:null,capabilities:{manager:true}}});
    if(url.pathname===path+'/staffing-closeout/held'){
      expect(route.request().method()).toBe('GET');expect(url.searchParams.get('serviceVersion')).toBe('4');
      expect(route.request().headers()['x-tenant-id']).toBe(tenant);
      return route.fulfill({json:saved?{receipt:final}:{review:{summary,digest}}});
    }
    if(url.pathname===path+'/staffing-closeout/held/seal'){
      expect(route.request().method()).toBe('POST');
      expect(route.request().postDataJSON()).toEqual({serviceVersion:4,digest,confirmed:true});
      commits++;
      if(recovery==='refused')return route.fulfill({status:409,json:{error:'Staffing evidence changed.'}});
      saved=true;
      if(recovery==='wrong-summary'||recovery==='wrong-direct-recovered')
        return route.fulfill({status:201,json:{receipt:wrongSummary}});
      if(recovery!=='normal')return route.abort('connectionreset');
      return route.fulfill({status:201,json:{receipt:final}});
    }
    if(url.pathname===path+'/staffing-closeout/held/seal-receipt'){
      expect(route.request().method()).toBe('GET');
      expect(route.request().headers()['x-tenant-id']).toBe(tenant);
      expect(Object.fromEntries(url.searchParams)).toEqual({serviceVersion:'4',digest});
      recoveryReads++;
      return route.fulfill({json:{receipt:recovery==='wrong-summary'?wrongSummary:final,reviewDigest:recovery==='wrong-proof'?'0'.repeat(64):digest}});
    }
    if(url.pathname===path+'/staffing-closeout/held/follow-up-owners'){
      expect(route.request().method()).toBe('GET');
      expect(Object.fromEntries(url.searchParams)).toEqual({...basis,roleVersion:'3'});
      ownerReads++;
      return route.fulfill({json:{...basis,roleId:ownerReads===1?'av':basis.roleId,candidates:[owner]}});
    }
    if(url.pathname===path+'/staffing-closeout/held/follow-up'){
      writes.push(route.request().postDataJSON());
      return route.fulfill({status:201,json:{followup:{id:'saved-gap',roleId:basis.roleId,roleVersion:basis.roleVersion,
        ownerUserId:'00000000-0000-4000-a000-000000000001',status:'assigned',version:1,due:'2027-12-07',ownerChoice:{linkId:owner.linkId,linkVersion:owner.linkVersion,rosterVersion:owner.rosterVersion}}}});
    }
    if(route.request().method()!=='GET')throw new Error('No source record should be altered.');
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing staffing closeout fixture script');
  async function show(){
    await page.addScriptTag({content:js!.text});
    await page.getByLabel('Show services').selectOption('all');
    await page.getByText('Close out adult volunteer staffing',{exact:true}).click();
    await page.getByRole('button',{name:'Load staff closeout evidence',exact:true}).click();
  }
  await page.goto(origin);await show();
  const desk=page.getByRole('region',{name:'Exact adult service staffing evidence'});
  await expect(desk).toContainText('Sound desk · Role v3 · Verified arrival receipt');
  await expect(desk).toContainText('Stage manager · Role v3 · Confirmed, no arrival recorded');
  await expect(desk).toContainText('Original service archive original-archive');
  const seal=desk.getByRole('button',{name:'Seal staffing closeout',exact:true});
  await expect(seal).toBeDisabled();
  const filter=desk.getByLabel('Filter staffing evidence');
  if(recovery==='normal'){
    const filteredRequests:string[]=[];
    page.on('request',request=>filteredRequests.push(request.url()));
    await expect(filter).toBeVisible({timeout:3000});
    await desk.getByRole('checkbox').check();
    await filter.selectOption('gaps');
    await expect(desk).toContainText('1 exact arrivals across 2 recorded roles.');
    await expect(desk).toContainText('Showing 1 of 2 recorded roles.');
    await expect(desk.getByText(/Sound desk · Role v3/)).toHaveCount(0);
    await expect(desk.getByRole('listitem').filter({hasText:'Confirmed, no arrival recorded'})).toBeVisible();
    await expect(desk.getByRole('checkbox')).toBeDisabled();
    await expect(seal).toBeDisabled();
    await filter.selectOption('unmatched-arrival');
    await expect(desk).toContainText('No recorded roles match this filter.');
    await filter.selectOption('matched-arrival');
    await expect(desk.getByText(/Stage manager · Role v3/)).toHaveCount(0);
    await filter.selectOption('all');
    await expect(desk.getByRole('checkbox')).not.toBeChecked();
    expect(filteredRequests).toEqual([]);
    expect(commits).toBe(0);
  }
  await desk.getByRole('checkbox').check();
  await seal.click();
  if(recovery==='refused'){
    await expect(page.getByRole('alert')).toContainText('Staffing evidence changed.');
    await expect(seal).toHaveCount(0);
    expect(recoveryReads).toBe(0);
    expect(commits).toBe(1);
    return;
  }
  if(recovery==='wrong-proof'||recovery==='wrong-summary'){
    await expect(page.getByRole('alert')).toContainText('Could not confirm whether your closeout was sealed');
    await expect(page.getByText('Staffing closeout sealed · Receipt sealed-staffing',{exact:true})).toHaveCount(0);
    await expect(seal).toHaveCount(0);
    expect(recoveryReads).toBe(1);
    expect(commits).toBe(1);
    return;
  }
  await expect(page.getByText('Staffing closeout sealed · Receipt sealed-staffing',{exact:true})).toBeVisible();
  expect(recoveryReads).toBe(recovery==='lost'||recovery==='wrong-direct-recovered'?1:0);
  await page.reload();await show();
  await expect(desk).toContainText('Confirmed, no arrival recorded');
  await expect(desk.getByRole('button',{name:'Seal staffing closeout',exact:true})).toHaveCount(0);
  if(recovery==='normal')await filter.selectOption('no-arrival-record');
  await desk.getByRole('button',{name:'Review follow-up for Stage manager'}).click();
  if(recovery==='normal')await expect(filter).toBeDisabled();
  const assign=desk.getByRole('form',{name:'Assign archived staffing follow-up'});
  expect(writes).toEqual([]);
  await assign.getByRole('button',{name:'Find linked roster owners'}).click();
  await expect(page.getByRole('alert')).toContainText('for this staffing gap');
  await expect(assign.getByLabel('Linked roster owner')).toHaveCount(0);
  expect(writes).toEqual([]);
  await assign.getByRole('button',{name:'Refresh linked roster owners'}).click();
  await assign.getByLabel('Linked roster owner').selectOption(owner.linkId);
  await assign.getByLabel('Recorded follow-up date').fill('2027-12-07');
  const verified=assign.getByRole('checkbox');
  await verified.check();
  await assign.getByLabel('Linked roster owner').selectOption('');
  await assign.getByLabel('Linked roster owner').selectOption(owner.linkId);
  await expect(verified).not.toBeChecked();
  expect(writes).toEqual([]);
  await verified.check();
  await assign.getByRole('button',{name:'Assign private staffing follow-up'}).click();
  await expect(page.getByText('Private staffing follow-up recorded · saved-gap',{exact:true})).toBeVisible();
  expect(writes).toEqual([{...basis,ownerChoice:{linkId:owner.linkId,linkVersion:2,rosterVersion:3},due:'2027-12-07',
    adultStaffVerified:true,confirmed:true}]);
  expect(commits).toBe(1);
}
