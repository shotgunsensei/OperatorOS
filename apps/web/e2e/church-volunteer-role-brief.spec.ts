import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import {readFile} from 'node:fs/promises';
import {churchRoleMaterialPack} from '@operatoros/sdk/church-role-material-packs';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Private role brief opens only beside the current accepted assignment on a phone',async({page})=>{
  const origin='http://127.0.0.1:41892',tenant='church-volunteer-fixture';
  const path='/api/modules/church-ops/industry-operations/volunteer-self';
  const audits:unknown[]=[],acknowledgeWrites:unknown[]=[];let published=true, revision=1,acknowledged=false;
  let prep:Record<string,unknown>|null=null,prepWrites=0;
  let instruction:Record<string,unknown>|null=null;const instructionWrites:unknown[]=[];
  const firstBrief='5d246bbe-3d73-4505-a746-ef2b768fc00a',laterBrief='b9388633-76ac-4d31-9a0f-e453877a905b';
  const row={coverageId:'97e994c7-293e-40e9-b9d9-6d29c919a4fc',coverageVersion:2,serviceVersion:1,role:'Sound',
    service:'Sunday',date:'2027-12-05',time:'09:00',location:'Sanctuary',status:'assigned'};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import ChurchVolunteerSelf from './src/components/industry/ChurchVolunteerSelf';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchVolunteerSelf/>);
  `},bundle:true,write:false,outfile:'church-volunteer-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    expect(route.request().headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===path)return route.fulfill({json:{assignments:audits.length?[{...row,status:'confirmed',coverageVersion:2+revision,serviceVersion:revision,time:revision===1?'09:00':'10:30'}]:[row]}});
    if(url.pathname===path+'/role-material-request/'+row.coverageId){
      if(route.request().method()==='POST'){
        const input=route.request().postDataJSON();instructionWrites.push(input);
        instruction={id:'instruction-request',version:1,status:'requested',requestId:input.requestId,step:input.step,decisionId:null,fulfilledBriefId:null};
        return route.fulfill({json:{request:instruction}});
      }
      return route.fulfill({json:{coverageId:row.coverageId,coverageVersion:2+revision,serviceVersion:revision,requests:instruction?[instruction]:[],
        publishedSteps:['check-in','reset-station'],mayRequest:!instruction,mayDecide:false}});
    }
    if(url.pathname===path+'/role-preparation/'+row.coverageId){
      const answer=(json:unknown)=>route.fulfill({json,headers:{'Cache-Control':'private, no-store'}});
      if(route.request().method()==='POST'){
        const input=route.request().postDataJSON();prepWrites++;
        expect(input).toMatchObject({briefId:firstBrief,coverageVersion:3,serviceVersion:1,step:'check-in',state:'needs-help',previousId:null,confirmed:true});
        prep={id:'private-prep',requestId:input.requestId,step:input.step,state:input.state,previousId:null,sequence:1,recordedAt:'2027-12-05T09:00:00Z'};
        return answer({progress:prep});
      }
      return answer({coverageId:row.coverageId,coverageVersion:3,serviceVersion:1,briefId:firstBrief,mayAssist:false,
        steps:[{step:'check-in',current:prep},{step:'reset-station',current:null}]});
    }
    if(url.pathname===path+'/brief/'+row.coverageId+'/acknowledge'){
      acknowledgeWrites.push(route.request().postDataJSON());acknowledged=true;
      return route.fulfill({json:{briefId:revision===1?firstBrief:laterBrief,acknowledgment:{id:'ack-private',recordedAt:'2027-12-05T09:00:00.000Z'}}});
    }
    if(url.pathname===path+'/brief/'+row.coverageId)return published
      ?route.fulfill({json:{coverageId:row.coverageId,coverageVersion:2+revision,serviceVersion:revision,briefId:revision===1?firstBrief:laterBrief,steps:['check-in','reset-station'],...(revision===2?{materialPack:churchRoleMaterialPack('audio-station-v1')}:{ }),
        acknowledgment:revision===1&&acknowledged?{id:'ack-private',recordedAt:'2027-12-05T09:00:00.000Z'}:null}})
      :route.fulfill({status:404,json:{error:'Not found'}});
    if(url.pathname===path+'/respond'){
      audits.push(route.request().postDataJSON());
      return route.fulfill({json:{receiptId:'one-receipt',response:'accept'}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church volunteer fixture script');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Load my assignments'}).click();
  await expect(page.getByRole('heading',{name:'Sunday: Sound'})).toBeVisible();
  await page.getByRole('button',{name:'Review acceptance'}).click();
  await page.getByRole('button',{name:'Confirm acceptance'}).click();
  await expect(page.getByRole('status').filter({hasText:'Receipt:'})).toContainText('Receipt: one-receipt');
  await expect(page.getByText('2027-12-05 at 09:00 · Sanctuary · Confirmed')).toBeVisible();
  expect(audits).toHaveLength(1);
  await page.getByText('Request missing role instructions',{exact:true}).click();
  await page.getByRole('button',{name:'Load exact instruction requests'}).click();
  const requestForm=page.getByRole('form',{name:'Request a missing operational step'});
  await requestForm.getByLabel('Missing instruction').selectOption('check-equipment');
  await requestForm.getByRole('checkbox').check();
  await requestForm.getByRole('button',{name:'Create instruction request'}).click();
  await expect(page.getByText('Internal instruction requested. No notice sent.')).toBeVisible();
  expect(instructionWrites).toEqual([{coverageVersion:3,serviceVersion:1,requestId:expect.any(String),step:'check-equipment',confirmed:true}]);
  await page.getByRole('button',{name:'Open my role brief'}).click();
  await expect(page.getByRole('region',{name:'Current role brief'})).toContainText('Reset your station before you leave');
  const review=page.getByRole('region',{name:'Current role brief'});
  const acknowledge=review.getByRole('button',{name:'Acknowledge current role brief'});
  await expect(acknowledge).toBeDisabled();
  await review.getByRole('checkbox',{name:'I reviewed these exact operational steps.'}).check();
  await acknowledge.click();
  await expect(review.getByRole('status')).toContainText('Receipt ack-private');
  expect(acknowledgeWrites).toEqual([{briefId:firstBrief,coverageVersion:3,serviceVersion:1,acknowledged:true}]);
  const savedGuide=page.waitForEvent('download');await review.getByRole('button',{name:'Download printable operational role guide'}).click();
  const guide=await savedGuide;expect(guide.suggestedFilename()).toBe('church-operational-role-guide.html');
  const html=await readFile((await guide.path())!,'utf8');expect(html).toContain('Reset your station before you leave');expect(html).toContain('not current approval');expect(html).not.toContain(row.coverageId);expect(html).not.toContain(firstBrief);expect(html).not.toContain('Sanctuary');expect(html).not.toContain('ack-private');
  expect(acknowledgeWrites).toHaveLength(1);

  await review.getByText('Prepare for my assigned role',{exact:true}).click();
  const prepDesk=review.getByRole('region',{name:'Exact role preparation'});await prepDesk.getByRole('button',{name:'Load exact role preparation'}).click();
  await prepDesk.getByRole('button',{name:'Needs coordinator help: Check in with the service coordinator'}).click();
  await expect(prepDesk.getByRole('button',{name:'Record exact preparation step'})).toBeDisabled();
  await prepDesk.getByRole('checkbox').check();await prepDesk.getByRole('button',{name:'Record exact preparation step'}).click();
  await expect(prepDesk.getByText('Needs coordinator help',{exact:true})).toBeVisible();expect(prepWrites).toBe(1);

  revision=2;
  await page.getByRole('button',{name:'Open my role brief'}).click();
  await expect(page.getByRole('alert')).toContainText('Load your assignments again');
  await expect(page.getByRole('region',{name:'Current role brief'})).toHaveCount(0);
  await expect(page.getByText(/09:00 · Sanctuary/)).toHaveCount(0);
  await page.getByRole('button',{name:'Load my assignments'}).click();
  await expect(page.getByText('2027-12-05 at 10:30 · Sanctuary · Confirmed')).toBeVisible();
  const asked=page.waitForRequest(req=>new URL(req.url()).pathname===path+'/brief/'+row.coverageId);
  await page.getByRole('button',{name:'Open my role brief'}).click();
  expect(new URL((await asked).url()).searchParams.toString()).toBe('coverageVersion=4&serviceVersion=2');
  await expect(page.getByRole('region',{name:'Current role brief'})).toContainText('Reset your station before you leave');
  await expect(review.getByRole('region',{name:'Assigned operational role guide'})).toContainText('Audio station guide');
  await expect(review.getByText('During service',{exact:true})).toBeVisible();
  await review.getByRole('checkbox',{name:'I reviewed these exact operational steps and the assigned role guide.'}).check();
  await review.getByRole('button',{name:'Acknowledge current role brief'}).click();
  await expect(review.getByRole('status')).toContainText('Receipt ack-private');
  expect(acknowledgeWrites[1]).toEqual({briefId:laterBrief,coverageVersion:4,serviceVersion:2,acknowledged:true,materialPackId:'audio-station-v1'});
  published=false;
  await review.getByRole('button',{name:'Download printable operational role guide'}).click();
  await expect(page.getByRole('region',{name:'Current role brief'})).toHaveCount(0);
  await page.getByRole('button',{name:'Open my role brief'}).click();
  await expect(page.getByRole('alert')).toContainText('No current role brief');
  await expect(page.getByRole('region',{name:'Current role brief'})).toHaveCount(0);
});

test('390px manager withholds mismatched role brief receipts and verifies withdrawal',async({page})=>{
  const origin='http://127.0.0.1:41893',tenant='church-brief-manager-fixture';
  const path='/api/modules/church-ops/industry-operations/volunteer-self';
  const assignment={coverageId:'coverage-fixture',coverageVersion:2,serviceVersion:1};
  const selected='private-role-brief',withdrawal='private-withdrawal';
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {ChurchRoleBrief} from './src/components/industry/ChurchVolunteerSelf';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchRoleBrief tenantId=${JSON.stringify(tenant)}
      disabled={false} slot={{id:'coverage-fixture',version:2}} service={{id:'service-fixture',version:1}}/>);
  `},bundle:true,write:false,outfile:'church-brief-manager.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  let stale=true,briefId:string|null=null,basis:string|null=null,posts=0;
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    expect(request.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===path+'/brief-admin/'+assignment.coverageId&&request.method()==='GET'){
      return route.fulfill({json:{...assignment,coverageVersion:stale?1:2,briefId,basis,steps:briefId?['check-in']:[],...(briefId?{materialPack:churchRoleMaterialPack('presentation-v1'),materialCurrent:true}:{})}});
    }
    if(url.pathname===path+'/brief'&&request.method()==='POST'){
      posts++;
      if(posts===1){
        expect(request.postDataJSON()).toEqual({...assignment,action:'publish',basis:null,adultRoleAttested:true,steps:['check-in'],materialPackId:'presentation-v1'});
        briefId=selected;basis=selected;
        return route.fulfill({json:{published:true,briefId:'unrelated-role-brief'}});
      }
      expect(request.postDataJSON()).toEqual({...assignment,action:'withdraw',briefId:selected});
      briefId=null;basis=withdrawal;
      return route.fulfill({json:{published:false,briefId:selected}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  await page.getByText('Private role brief',{exact:true}).click();
  const load=page.getByRole('button',{name:'Load role brief'});
  await load.click();
  await expect(page.getByRole('status')).toContainText('did not match this assignment');
  await expect(page.getByRole('button',{name:'Publish checked steps'})).toHaveCount(0);
  stale=false;
  await load.click();
  await page.getByRole('checkbox',{name:'Check in with the service coordinator'}).check();
  await page.getByLabel('Optional operational role guide').selectOption('presentation-v1');
  await expect(page.getByRole('region',{name:'Assigned operational role guide'})).toContainText('Presentation and livestream guide');
  await page.getByRole('checkbox',{name:/I verified this is an adult/}).check();
  await page.getByRole('button',{name:'Publish checked steps'}).click();
  await expect(page.getByRole('status')).toContainText('exact role brief change could not be confirmed');
  await expect(page.getByRole('button',{name:'Withdraw published role brief'})).toHaveCount(0);
  expect(posts).toBe(1);
  await load.click();
  await page.getByRole('button',{name:'Withdraw published role brief'}).click();
  await expect(page.getByRole('status')).toContainText('Role brief withdrawn.');
  expect(posts).toBe(2);
});
