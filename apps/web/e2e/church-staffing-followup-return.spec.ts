import { expect,test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname,resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone manager returns exact completion and original owner re-acknowledges and finishes',async({page})=>{
  const origin='http://127.0.0.1:41982',tenant='church-return-synthetic';
  const path='/api/modules/church-ops/industry-operations/service-followups';
  const done='2027-12-05T12:00:00.000Z';
  const task={id:'task',title:'Review archived staffing gap',status:'completed',version:3,team:'Service operations',
    due:'2027-12-06',task:'Review the archive',acknowledgedAt:done,completedAt:done};
  const archived={id:'service',tenantId:tenant,kind:'service',status:'completed',title:'Synthetic conclusion',version:2,data:{},updatedAt:done};
  const managerRow={...task,tenantId:tenant,kind:'church_service_followup',updatedAt:done,data:{...task,serviceId:'service',
    staffingArchiveId:'archive',staffingCloseoutId:'closeout'}};
  const commands:string[]=[];
  let phase=3;
  const returned={receiptId:'immutable-return',reason:'wrong-source-reviewed',priorCompletedAt:done};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Owner,{ ChurchServiceFollowupCoordinator as Coordinator } from './src/components/industry/ChurchServiceFollowup';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    const route=location.pathname;
    createRoot(document.getElementById('root')!).render(route==='/owner'?<Owner/>:<Coordinator tenantId={${JSON.stringify(tenant)}}
       service={${JSON.stringify(archived)}} records={${JSON.stringify([managerRow])}} disabled={false} create={async()=>{}}
       run={async action=>action()} />);
  `},bundle:true,write:false,outfile:'church-return-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/manager'||url.pathname==='/owner')return route.fulfill({contentType:'text/html',
      body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
    const currentTask=()=>({...task,status:phase===4?'assigned':phase===5?'acknowledged':'completed',version:phase,
      ...(phase>=4?{returned}:{}),...(phase===4?{completedAt:null,acknowledgedAt:null}:phase===5?{completedAt:null}:{})});
    if(url.pathname===path+'/manager/task/task/return'){
      expect(route.request().method()).toBe('POST');
      expect(route.request().postDataJSON()).toEqual({expectedVersion:3,expectedCompletedAt:done,archiveId:'archive',closeoutId:'closeout',
        requestId:expect.any(String),reason:'wrong-source-reviewed',confirmed:true});
      commands.push('return');phase=4;
      return route.fulfill({status:201,json:{task:currentTask(),returnReceiptId:returned.receiptId}});
    }
    if(url.pathname===path&&route.request().method()==='GET')return route.fulfill({json:{tasks:[currentTask()]}});
    if(url.pathname===path+'/task/action'){
      const input=route.request().postDataJSON();
      expect(input).toEqual({expectedVersion:phase,action:phase===4?'acknowledge':'complete'});
      phase++;commands.push(input.action);return route.fulfill({json:{task:currentTask()}});
    }
    return route.abort();
  });
  const js=bundle.outputFiles.find(f=>f.path.endsWith('.js'));
  if(!js)throw new Error('Missing reviewed return fixture');
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin+'/manager');await page.addScriptTag({content:js.text});
  await page.getByText('Team handoff and after-action tasks',{exact:true}).click();
  await page.getByRole('button',{name:'Review return of Review archived staffing gap',exact:true}).click();
  const form=page.getByRole('form',{name:'Return exact completed staffing follow-up'});
  await form.getByLabel('Reason for returning completion').selectOption('wrong-source-reviewed');
  await form.getByRole('checkbox').check();
  await form.getByRole('button',{name:'Return to original owner',exact:true}).click();
  await expect(page.getByText('Returned to the same owner · Receipt immutable-return',{exact:true})).toBeVisible();
  await page.goto(origin+'/owner');await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Load my follow-ups',exact:true}).click();
  await expect(page.getByRole('region',{name:'Recorded return of previous completion'})).toContainText('Wrong source reviewed');
  await page.getByRole('button',{name:'Review acknowledgement',exact:true}).click();
  await page.getByRole('button',{name:'Confirm acknowledge',exact:true}).click();
  await page.getByRole('button',{name:'Review completion',exact:true}).click();
  await page.getByRole('button',{name:'Confirm complete',exact:true}).click();
  await expect(page.getByRole('region',{name:'Recorded return of previous completion'})).toContainText('The returned task is complete.');
  expect(commands).toEqual(['return','acknowledge','complete']);
});
