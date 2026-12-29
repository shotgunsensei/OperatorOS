import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone manager reviews exact service coverage, while ordinary staff do not see the review',async({page})=>{
  const tenantId='fictional-qualification-church',origin='http://127.0.0.1:41933';
  const path='/api/modules/church-ops/industry-operations';
  const base={tenantId,version:1,updatedAt:'2026-12-12T15:00:00Z'};
  const records:Array<Record<string,unknown>>=[
    {...base,id:'service',kind:'service',status:'planned',title:'Sunday overnight',data:{date:'2027-01-17',time:'23:30',durationMinutes:'90',location:'Main',handoff:'',recurringCampusId:'campus'}},
    {...base,id:'campus',kind:'church_campus',status:'active',title:'East campus',data:{code:'EAST',timeZone:'America/New_York'}},
    {...base,id:'one',kind:'volunteer',status:'active',title:'Taylor Example',data:{team:'Audio',roleNotes:''}},
    {...base,id:'two',kind:'volunteer',status:'active',title:'Riley Example',data:{team:'Audio',roleNotes:''}},
    {...base,id:'slot',kind:'coverage',status:'open',title:'Sound desk',data:{serviceId:'service',assignment:'',volunteerId:'',handoff:'',qualificationCode:'AUDIO-DESK'}},
    {...base,id:'expired',kind:'volunteer_qualification',status:'verified',title:'Verified operational role qualification',
      data:{volunteerId:'one',code:'AUDIO-DESK',from:'2027-01-01',through:'2027-01-17',proofRef:'QF-OLD001'}},
    {...base,id:'valid',kind:'volunteer_qualification',status:'verified',title:'Verified operational role qualification',
      data:{volunteerId:'two',code:'AUDIO-DESK',from:'2027-01-01',through:'2027-01-18',proofRef:'QF-NEW001'}},
  ];
  let mode:string='manager';
  let reviewed=0,stale=false,unavailable=false;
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
    if(url.pathname===path+'/coverage-review'){
      expect(method).toBe('GET');
      expect(Object.fromEntries(url.searchParams)).toEqual({serviceId:'service',serviceVersion:'1'});
      expect(route.request().headers()['x-tenant-id']).toBe(tenantId);
      expect(manager).toBe(true);
      reviewed++;
      if(unavailable)return route.fulfill({status:503,json:{error:"Coverage could not be verified."}});
      return route.fulfill({json:{serviceId:'service',serviceVersion:1,campus:'East campus',timeZone:'America/New_York',
        from:'2027-01-17',through:'2027-01-18',checkedAt:'2027-01-15T15:00:00.000Z',attention:[
          {id:'slot',version:stale?2:1,title:'Sound desk',volunteer:stale?'Taylor Example':null,coverageStatus:stale?'assigned':'open',requiredCode:null,verifiedThrough:null,flags:[stale?'awaiting-confirmation':'open']},
          {id:'audio',version:3,title:'Night sound',volunteer:'Taylor Example',coverageStatus:'assigned',requiredCode:'AUDIO-DESK',
            verifiedThrough:'2027-01-17',flags:['awaiting-confirmation','proof-expires-before-end']},
        ]}});
    }
    if(method!=='GET')throw new Error('Coverage review must not change staffing.');
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=result.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church fixture script');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByText('Manager coverage and qualification review',{exact:true}).click();
  await page.getByRole('button',{name:'Check coverage now',exact:true}).click();
  const review=page.getByRole('region',{name:'Exact service coverage results'});
  await expect(review).toContainText('East campus · America/New_York · Occupied local dates 2027-01-17 through 2027-01-18');
  await expect(review).toContainText('Sound desk');
  await expect(review).toContainText('Awaiting confirmation · Proof expires before the final occupied day');
  await expect(review).not.toContainText('QF-');
  const filter=review.getByLabel('Show coverage concerns');
  await filter.selectOption('confirmation');
  await expect(review.getByText('Night sound',{exact:true})).toBeVisible();
  await expect(review.getByText('Sound desk',{exact:true})).toHaveCount(0);
  await filter.selectOption('qualification');
  await expect(review.getByText('Night sound',{exact:true})).toBeVisible();
  await expect(review.getByText('Sound desk',{exact:true})).toHaveCount(0);
  await filter.selectOption('open');
  await expect(review.getByText('Sound desk',{exact:true})).toBeVisible();
  await expect(review.getByText('Night sound',{exact:true})).toHaveCount(0);
  await expect(review).toContainText('Showing 1 of 2 concerns');
  expect(reviewed).toBe(1);
  const shortlistButton=review.getByRole('button',{name:'Start shortlist for Sound desk',exact:true});
  await expect(shortlistButton).toBeVisible();
  await expect(review.getByRole('button',{name:'Start shortlist for Night sound',exact:true})).toHaveCount(0);
  await shortlistButton.click();
  const activeSlot=page.getByRole('article').filter({has:page.getByRole('heading',{name:'Sound desk',exact:true})});
  const native=activeSlot.getByText('Compare eligible volunteers',{exact:true});
  await expect(native).toBeFocused();
  await native.click(); // Collapse. A now-assigned role must not reopen the native shortlist.
  stale=true;
  await shortlistButton.click();
  await expect(page.getByRole('alert')).toContainText('This exact open role changed');
  await expect(native).not.toBeFocused();
  await expect(review.getByRole('button',{name:'Start shortlist for Sound desk',exact:true})).toHaveCount(0);
  await expect(review).toContainText('No concerns match this filter.');
  await filter.selectOption('all');
  await expect(review.getByText('Sound desk',{exact:true})).toBeVisible();
  // The last successful recheck had changed the slot; restore the original
  // snapshot, then simulate an unavailable server during the next exact shortlist recheck.
  stale=false;
  await page.getByRole('button',{name:'Check coverage now',exact:true}).click();
  await expect(shortlistButton).toBeVisible();
  unavailable=true;
  await shortlistButton.click();
  await expect(page.getByRole('alert')).toContainText('Coverage could not be verified.');
  await expect(review).toHaveCount(0);
  await expect(native).not.toBeFocused();
  mode='staff';
  await page.reload();
  await page.addScriptTag({content:js.text});
  await expect(page.getByLabel('Assign Sound desk')).toBeVisible();
  await expect(page.getByText('Manager coverage and qualification review',{exact:true})).toHaveCount(0);
  expect(reviewed).toBe(5);
});


test('390px coordinator copies selected prior roles without copying assignments, then resolves original lost response',async({page})=>{
 const tenantId='fictional-role-template',origin='http://127.0.0.1:41941',path='/api/modules/church-ops/industry-operations/role-template';
 const base={tenantId,version:1,kind:'service',status:'planned',updatedAt:'2027-01-01T00:00:00Z'};
 const source={...base,id:'source',title:'Prior service',data:{recurringCampusId:'campus',recurringSeriesId:'series',date:'2027-01-17'}};
 const target={...base,id:'target',title:'Future service',data:{recurringCampusId:'campus',recurringSeriesId:'series',date:'2027-01-24'}};
 const facts={sourceId:source.id,sourceVersion:1,sourceTitle:source.title,sourceDate:source.data.date,targetId:target.id,targetVersion:1,
  targetTitle:target.title,targetDate:target.data.date,targetTime:'09:00',campus:'East Campus',digest:'a'.repeat(64),
  roles:[{id:'sound',version:2,title:'Sound desk',qualificationCode:'AUDIO-DESK'},{id:'lights',version:1,title:'Lighting',qualificationCode:''}]};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
   import React from 'react';import {createRoot} from 'react-dom/client';
   import Template from './src/components/industry/ChurchRoleTemplate';
   localStorage.setItem('activeTenantId',${JSON.stringify(tenantId)});
   createRoot(document.getElementById('root')!).render(<Template tenantId={${JSON.stringify(tenantId)}} target={${JSON.stringify(target)}} records={${JSON.stringify([source,target])}} disabled={false} reload={()=>{}}/>);
 `},bundle:true,write:false,outfile:'church-role-template.js',format:'iife',platform:'browser',jsx:'automatic',
   define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
   alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const writes:any[]=[];
 await page.route('**/*',async route=>{
   const url=new URL(route.request().url());if(url.origin!==origin)return route.abort();
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
   expect(route.request().headers()['x-tenant-id']).toBe(tenantId);
   if(url.pathname===path+'/review')return route.fulfill({json:facts});
   if(url.pathname===path+'/confirm'){writes.push(route.request().postDataJSON());return route.abort();}
   if(url.pathname===path+'/receipt/'+writes[0]?.requestId)return route.fulfill({json:{receiptId:'original',requestId:writes[0].requestId,
     sourceId:source.id,targetId:target.id,roles:[{sourceRoleId:'sound',roleId:'new-open-role',title:'Sound desk',qualificationCode:'AUDIO-DESK'}]}});
   return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Reuse staffing roles from an earlier service',{exact:true}).click();
 await page.getByLabel('Earlier service').selectOption('source');
 await page.getByRole('button',{name:'Review prior staffing roles'}).click();
 const review=page.getByRole('region',{name:'Reviewed role template'});
 await review.getByRole('checkbox',{name:'Sound desk - requires AUDIO-DESK'}).check();
 await expect(review.getByRole('button',{name:'Copy selected open roles'})).toBeDisabled();
 await review.getByRole('checkbox',{name:/Create only these 1 open roles/}).check();
 await review.getByRole('button',{name:'Copy selected open roles'}).click();
 await page.getByRole('button',{name:'Check original role copy receipt'}).click();
 await expect(page.getByRole('status')).toContainText('1 open roles created');
 expect(writes).toHaveLength(1);expect(writes[0].selected).toEqual(['sound']);
});
