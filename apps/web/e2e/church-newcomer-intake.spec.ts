import { expect, test, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

type Followup={id:string;reference:string;alias:string|null;status:string;version:number;visitDate:string;due:string;contact:string;blockerEligible?:boolean};
const singleTask:Followup={id:'task',reference:'VC-2DQ31E',alias:null,status:'assigned',version:2,visitDate:'2027-12-05',due:'2027-12-06',contact:'opted-out'};
async function openFixture(page:Page,tasks:Followup[],fault?:'mismatch'|'lost-before-save'|'no-longer-assigned'){
  const origin='http://127.0.0.1:41899',tenant='church-newcomer-tenant',path='/api/modules/church-ops/industry-operations/newcomer-followups';
  const actions:unknown[]=[];
  const task=tasks[0];
  let reads=0;
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import ChurchNewcomerOwner from './src/components/industry/ChurchNewcomerFollowup';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchNewcomerOwner/>);
  `},bundle:true,write:false,outfile:'church-newcomer-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path){reads++;return route.fulfill({json:{tasks:fault==='no-longer-assigned'&&reads>1?[]:tasks}});}
    if(url.pathname===path+'/task/blocker'){
      const body=route.request().postDataJSON();actions.push(body);
      const receipt={id:'blocker-receipt',taskId:task.id,requestId:body.requestId,action:'open',reason:body.reason,resultVersion:task.version+1};
      Object.assign(task,{version:task.version+1,blocker:{id:receipt.id,state:'open',reason:body.reason,resolutionId:null,resolutionReason:null}});
      return route.fulfill({json:{receipt,task}});
    }
    if(url.pathname===path+'/task/action'){
      const body=route.request().postDataJSON();actions.push(body);
      if(actions.length===1&&(fault==='lost-before-save'||fault==='no-longer-assigned'))return route.abort('connectionreset');
      task.status=body.action==='acknowledge'?'acknowledged':'completed';task.version++;
      if(actions.length===1&&fault==='mismatch')return route.fulfill({json:{task:{...task,contact:'not-recorded'}}});
      return route.fulfill({json:{task}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church newcomer fixture');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Load my newcomer tasks',exact:true}).click();
  return {actions,readCount:()=>reads};
}

test('Phone internal follow-up keeps opt-out visible and completion separate from acknowledging',async({page})=>{
  const {actions}=await openFixture(page,[{...singleTask}]);
  await expect(page.getByRole('heading',{name:'VC-2DQ31E',exact:true})).toBeVisible();
  await expect(page.getByText('Explicit opt-out: do not contact.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Review internal task completion',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Review task acknowledgement',exact:true}).click();
  await page.getByRole('button',{name:'Confirm acknowledge',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Internal task acknowledged.');
  await page.getByRole('button',{name:'Review internal task completion',exact:true}).click();
  await page.getByRole('button',{name:'Confirm complete',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Internal task completed.');
  await expect(page.getByText('Explicit opt-out: do not contact.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:/send|email|sms/i})).toHaveCount(0);
  expect(actions).toEqual([{action:'acknowledge',expectedVersion:2},{action:'complete',expectedVersion:3}]);
});


test('Phone owner filters dated internal follow-ups without writing or weakening opt-out',async({page})=>{
  await page.clock.setFixedTime(new Date('2027-12-06T00:01:00Z'));
  const f=(id:string,due:string,status='assigned')=>({...singleTask,id,reference:id,due,status});
  const {actions,readCount}=await openFixture(page,[
    f('VC-PAST','2027-12-05'),f('VC-TODAY','2027-12-06'),
    f('VC-FUTURE','2027-12-07'),f('VC-COMPLETE','2027-12-05','completed'),
    f('VC-INVALID','2027-11-31'),f('VC-UNKNOWN','2027-12-05','unknown'),
  ]);
  const item=(reference:string)=>page.getByRole('article',{name:reference,exact:true});
  const filter=page.getByLabel('Show follow-ups',{exact:true});
  await filter.selectOption('overdue');
  await expect(item('VC-PAST')).toBeVisible();
  for(const name of ['VC-TODAY','VC-FUTURE','VC-COMPLETE','VC-INVALID','VC-UNKNOWN'])
    await expect(item(name)).toHaveCount(0);
  await expect(item('VC-PAST').getByText('Explicit opt-out: do not contact.',{exact:true})).toBeVisible();
  await item('VC-PAST').getByRole('button',{name:'Review task acknowledgement',exact:true}).click();
  await expect(filter).toBeDisabled();
  await page.getByRole('button',{name:'Go back',exact:true}).click();
  await filter.selectOption('today');
  await expect(item('VC-TODAY')).toBeVisible();
  await expect(item('VC-PAST')).toHaveCount(0);
  await filter.selectOption('all');
  await expect(item('VC-COMPLETE')).toBeVisible();
  expect(readCount()).toBe(1);
  expect(actions).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});


for(const fault of ['mismatch','lost-before-save','no-longer-assigned'] as const)test('Phone owner checks the exact internal follow-up before repeating an action: '+fault,async({page})=>{
  const {actions,readCount}=await openFixture(page,[{...singleTask}],fault);
  const review=page.getByRole('region',{name:'Confirm internal follow-up action'});
  await page.getByRole('button',{name:'Review task acknowledgement'}).click();
  await review.getByRole('button',{name:'Confirm acknowledge'}).click();
  await expect(page.getByRole('alert')).toContainText('Could not confirm this exact follow-up action.',{timeout:2500});
  await expect(page.getByText('Internal task acknowledged.')).toHaveCount(0);
  await expect(review.getByRole('button',{name:'Confirm acknowledge'})).toHaveCount(0);
  await review.getByRole('button',{name:'Check saved follow-up'}).click();
  expect(readCount()).toBe(2);
  expect(actions).toHaveLength(1);
  if(fault==='no-longer-assigned'){
    await expect(page.getByRole('alert')).toContainText('This follow-up changed or is no longer assigned to you.');
    await expect(page.getByRole('heading',{name:singleTask.reference,exact:true})).toHaveCount(0);
    await expect(review).toHaveCount(0);
    return;
  }
  if(fault==='lost-before-save'){
    await expect(review.getByText('The follow-up is unchanged. You can retry the original action.')).toBeVisible();
    await review.getByRole('button',{name:'Confirm acknowledge'}).click();
    expect(actions).toEqual([{action:'acknowledge',expectedVersion:2},{action:'acknowledge',expectedVersion:2}]);
  }
  await expect(page.getByRole('status')).toHaveText('Internal task acknowledged.');
  await expect(page.getByText('Explicit opt-out: do not contact.',{exact:true})).toBeVisible();
  await expect(review).toHaveCount(0);
});

test('Phone assigned owner reports an anonymous dependency and cannot complete while blocked',async({page})=>{
  const {actions}=await openFixture(page,[{...singleTask,status:'acknowledged',blockerEligible:true}]);
  await page.getByRole('button',{name:'Report internal work blocker'}).click();
  const form=page.getByRole('form',{name:'Report exact internal dependency'});
  await form.getByLabel('Internal blocker reason').selectOption('internal-material-unavailable');
  await form.getByRole('checkbox').check();
  await form.getByRole('button',{name:'Record internal blocker'}).click();
  await expect(page.getByText(/Blocked: Internal material unavailable/)).toBeVisible();
  await expect(page.getByRole('button',{name:'Review internal task completion'})).toHaveCount(0);
  await expect(page.getByText('Explicit opt-out: do not contact.',{exact:true})).toBeVisible();
  expect(actions).toEqual([{expectedVersion:2,requestId:expect.any(String),reason:'internal-material-unavailable',confirmed:true}]);
});
