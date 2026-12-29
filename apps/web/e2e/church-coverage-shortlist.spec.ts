import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

for(const malformed of [false,true])test(malformed?'Phone manager rejects a shortlist response for a different roster revision':'Phone manager compares exact volunteers and records an assignment pending volunteer acceptance',async({page})=>{
  const tenantId='fictional-qualification-church',origin='http://127.0.0.1:41933';
  const path='/api/modules/church-ops/industry-operations';
  const base={tenantId,version:1,updatedAt:'2026-12-12T15:00:00Z'};
  const records:Array<Record<string,unknown>>=[
    {...base,id:'service',kind:'service',status:'planned',title:'Sunday overnight',data:{date:'2027-01-17',time:'23:30',durationMinutes:'90',location:'Main',handoff:'',recurringCampusId:'campus'}},
    {...base,id:'campus',kind:'church_campus',status:'active',title:'East campus',data:{code:'EAST',timeZone:'America/New_York'}},
    {...base,id:'one',kind:'volunteer',status:'active',title:'Taylor Éxample',data:{team:'Audio',roleNotes:''}},
    {...base,id:'two',kind:'volunteer',status:'active',title:'Riley Example',data:{team:'Audio',roleNotes:''}},
    {...base,id:'slot',kind:'coverage',status:'open',title:'Sound desk',data:{serviceId:'service',assignment:'',volunteerId:'',handoff:'',qualificationCode:'AUDIO-DESK'}},
    {...base,id:'expired',kind:'volunteer_qualification',status:'verified',title:'Verified operational role qualification',
      data:{volunteerId:'one',code:'AUDIO-DESK',from:'2027-01-01',through:'2027-01-17',proofRef:'QF-OLD001'}},
    {...base,id:'valid',kind:'volunteer_qualification',status:'verified',title:'Verified operational role qualification',
      data:{volunteerId:'two',code:'AUDIO-DESK',from:'2027-01-01',through:'2027-01-18',proofRef:'QF-NEW001'}},
  ];
  let mode:string='manager';
  let reviewed=0,assigned=0,suggested=0,quickReviewed=0;
  const basis={serviceId:'service',serviceVersion:1,coverageId:'slot',coverageVersion:1},digest='a'.repeat(64);
  const result=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Church from './src/components/industry/ChurchOperations';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenantId)});
    createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenantId)}} canWrite />);
  `},bundle:true,write:false,outfile:'church-coverage-review.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    const method=route.request().method();
    const manager=mode==='manager';
    if(url.pathname===path&&method==='GET')return route.fulfill({json:{records:manager?records:records.filter(row=>row.kind!=='volunteer_qualification'),
      nextCursor:null,capabilities:{manager}}});
    if(url.pathname===path+'/coverage-shortlist/suggest'){
      expect(manager).toBe(true);
      expect(route.request().postDataJSON()).toEqual(basis);
      suggested++;
      return route.fulfill({json:{...basis,candidates:[{candidateId:'two',candidateVersion:1,eligible:true,name:'Riley Example',digest}],checked:1,remaining:0}});
    }
    if(url.pathname===path+'/coverage-shortlist/review'){
      expect(route.request().headers()['x-tenant-id']).toBe(tenantId);
      expect(manager).toBe(true);
      const payload=route.request().postDataJSON();
      if(payload.candidates.length===1){
        expect(payload).toEqual({...basis,candidates:[{candidateId:'two',candidateVersion:1}]});
        quickReviewed++;
        return route.fulfill({json:{candidates:[{candidateId:'two',candidateVersion:1,eligible:true,name:'Riley Example',digest}]}});
      }
      expect(route.request().postDataJSON()).toEqual({...basis,candidates:[
        {candidateId:'one',candidateVersion:1},{candidateId:'two',candidateVersion:1},
      ]});
      reviewed++;
      return route.fulfill({json:{candidates:[
        {candidateId:'one',candidateVersion:1,eligible:false,reason:'Not eligible for this exact service window.'},
        {candidateId:'two',candidateVersion:malformed&&reviewed===1?2:1,eligible:true,name:'Riley Example',digest},
      ]}});
    }
    if(url.pathname===path+'/coverage-shortlist/assign'){
      expect(manager).toBe(true);
      expect(route.request().postDataJSON()).toEqual({...basis,candidateId:'two',candidateVersion:1,digest,
        confirmed:true,verifiedAdult:true});
      assigned++;
      const slot=records.find(row=>row.id==='slot')!;
      Object.assign(slot,{status:'assigned',version:2,data:{...(slot.data as object),assignment:'Riley Example',volunteerId:'two'}});
      return route.fulfill({json:{...basis,receiptId:'shortlist-verified-receipt',state:'recorded-awaiting-volunteer-confirmation',
        assignedCoverageVersion:2,candidateId:'two',candidateVersion:1,reviewDigest:digest}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=result.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church fixture script');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByText('Compare eligible volunteers',{exact:true}).click();
  const options=page.getByRole('group',{name:'Candidates',exact:true});
  const filter=page.getByRole('searchbox',{name:'Filter active roster'});
  if(!malformed){
    await page.getByRole('button',{name:'Suggest eligible adults'}).click();
    await expect(page.getByRole('status').filter({hasText:'1 eligible suggestion(s)'})).toContainText('No duty assigned.');
    await expect(options.getByRole('checkbox',{name:'Riley Example',exact:true})).toBeChecked();
    await expect(page.getByRole('list',{name:'Eligibility checks'})).toContainText('Riley Example');
    expect(assigned).toBe(0);expect(suggested).toBe(1);
    await options.getByRole('checkbox',{name:'Riley Example',exact:true}).uncheck();
    await expect(page.getByRole('list',{name:'Eligibility checks'})).toHaveCount(0);
  }
  await filter.fill('example tay');
  await expect(options.getByRole('checkbox',{name:'Taylor Éxample',exact:true})).toBeVisible({timeout:2000});
  await expect(options.getByRole('checkbox',{name:'Riley Example',exact:true})).toHaveCount(0);
  await options.getByRole('checkbox',{name:'Taylor Éxample',exact:true}).check();
  await filter.fill('no matching volunteer');
  await expect(options.getByText('No other volunteers match this search.')).toBeVisible();
  await expect(options.getByRole('checkbox',{name:'Taylor Éxample',exact:true})).toBeChecked();
  await page.getByRole('button',{name:'Clear roster filter'}).click();
  await expect(filter).toBeFocused();
  await expect(filter).toHaveValue('');
  expect(reviewed).toBe(0);expect(assigned).toBe(0);
  await options.getByRole('checkbox',{name:'Riley Example',exact:true}).check();
  await page.getByRole('button',{name:'Check shortlist for this service'}).click();
  const checks=page.getByRole('list',{name:'Eligibility checks'});
  if(malformed){
    await expect(page.getByRole('alert')).toContainText('The shortlist did not match the selected adult roster entries.');
    await expect(checks).toHaveCount(0);
    await expect(page.getByRole('button',{name:'Assign reviewed volunteer'})).toHaveCount(0);
    expect(assigned).toBe(0);
    await page.getByRole('button',{name:'Check shortlist for this service'}).click();
  }
  await expect(checks).toContainText('Taylor Éxample · Not eligible for this exact service window.');
  await expect(checks.getByRole('button',{name:'Choose Taylor Éxample'})).toHaveCount(0);
  if(!malformed){await page.getByRole('button',{name:'Suggest eligible adults'}).click();await expect(checks).not.toContainText('Taylor');expect(suggested).toBe(2);}
  if(!malformed){
    await page.getByLabel('Assign Sound desk',{exact:true}).selectOption('two');
    await page.getByRole('button',{name:'Review selected adult before assigning'}).click();
    await expect(options.getByRole('checkbox',{name:'Riley Example',exact:true})).toBeChecked();
    await expect(page.getByRole('button',{name:'Check shortlist for this service'})).toBeFocused();
    expect(assigned).toBe(0);
    await page.getByRole('button',{name:'Check shortlist for this service'}).click();
  }else await checks.getByRole('button',{name:'Choose Riley Example'}).click();
  const review=page.getByRole('region',{name:'Review exact staffing assignment'});
  await expect(review).toContainText('role still needs the volunteer’s confirmation');
  await expect(review.getByRole('button',{name:'Assign reviewed volunteer'})).toBeDisabled();
  await review.getByRole('checkbox',{name:'I verified this is an adult volunteer'}).check();
  await review.getByRole('button',{name:'Assign reviewed volunteer'}).click();
  await expect(page.getByRole('status').filter({hasText:'shortlist-verified-receipt'})).toContainText('awaiting volunteer confirmation');
  expect(reviewed).toBe(malformed?2:1);
  expect(assigned).toBe(1);expect(quickReviewed).toBe(malformed?0:1);
  mode='staff';
  await page.reload();
  await page.addScriptTag({content:js.text});
  await expect(page.getByText('Compare eligible volunteers',{exact:true})).toHaveCount(0);
});
