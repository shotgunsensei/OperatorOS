import { expect, test, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

type Followup={id:string;reference:string;alias:string|null;status:string;version:number;visitDate:string;due:string;contact:string};
const singleTask:Followup={id:'task',reference:'VC-2DQ31E',alias:null,status:'assigned',version:2,visitDate:'2027-12-05',due:'2027-12-06',contact:'opted-out'};
async function openFixture(page:Page,tasks:Followup[]){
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
    if(url.pathname===path){reads++;return route.fulfill({json:{tasks}});}
    if(url.pathname===path+'/task/action'){
      const body=route.request().postDataJSON();actions.push(body);
      task.status=body.action==='acknowledge'?'acknowledged':'completed';task.version++;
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
