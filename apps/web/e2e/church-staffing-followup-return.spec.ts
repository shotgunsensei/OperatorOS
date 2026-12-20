import { expect,test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname,resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone manager returns exact completion and independently verifies the fresh completion',async({page})=>{
  const origin='http://127.0.0.1:41982',tenant='church-return-synthetic';
  const path='/api/modules/church-ops/industry-operations/service-followups';
  const done='2027-12-05T12:00:00.000Z';
  const task={id:'task',title:'Review archived staffing gap',status:'completed',version:3,team:'Service operations',
    due:'2027-12-06',task:'Review the archive',acknowledgedAt:done,completedAt:done};
  const archived={id:'service',tenantId:tenant,kind:'service',status:'completed',title:'Synthetic conclusion',version:2,data:{},updatedAt:done};
  const managerRow={...task,tenantId:tenant,kind:'church_service_followup',updatedAt:done,data:{...task,serviceId:'service',
    staffingArchiveId:'archive',staffingCloseoutId:'closeout'}};
  const commands:string[]=[];
  const verifyAttempts:unknown[]=[];
  let phase=3;
  const returned={receiptId:'immutable-return',reason:'wrong-source-reviewed',priorCompletedAt:done};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import Owner,{ ChurchServiceFollowupCoordinator as Coordinator } from './src/components/industry/ChurchServiceFollowup';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    const route=location.pathname;
    const row=${JSON.stringify(managerRow)};
    if(route==='/verified-review'){row.version=6;row.data.completedAt=${JSON.stringify(done)};Object.assign(row.data,{staffingReturnReceiptId:'immutable-return'});}
    function Manager(){
      const [error,setError]=useState('');
      return <>{error&&<p role="alert">{error}</p>}<Coordinator tenantId={${JSON.stringify(tenant)}}
        service={${JSON.stringify(archived)}} records={[row]} disabled={false} create={async()=>{}}
        run={async action=>{setError('');try{await action();}catch(e){setError(e.message);}}} /></>;
    }
    createRoot(document.getElementById('root')!).render(route==='/owner'?<Owner/>:<Manager/>);
  `},bundle:true,write:false,outfile:'church-return-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(['/manager','/owner','/verified-review'].includes(url.pathname))return route.fulfill({contentType:'text/html',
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
    if(url.pathname===path+'/manager/task/task/verify'){
      expect(route.request().method()).toBe('POST');
      expect(route.request().postDataJSON()).toEqual({expectedVersion:6,expectedCompletedAt:done,archiveId:'archive',closeoutId:'closeout',
        requestId:expect.any(String),sourceReviewed:true,outcomeVerified:true});
      const input=route.request().postDataJSON();
      verifyAttempts.push(input);commands.push('verify');
      return route.fulfill({status:verifyAttempts.length===1?201:200,json:{receipt:{
        id:'independent-final-receipt',completionVersion:6,taskId:'task',completedAt:done,archiveId:'archive',
        closeoutId:verifyAttempts.length===1?'another-closeout':'closeout',requestId:input.requestId,
      }}});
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
  await page.goto(origin+'/verified-review');await page.addScriptTag({content:js.text});
  await page.getByText('Team handoff and after-action tasks',{exact:true}).click();
  await page.getByRole('button',{name:'Review final verification of Review archived staffing gap',exact:true}).click();
  const final=page.getByRole('form',{name:'Verify exact staffing task completion'});
  await final.getByRole('checkbox',{name:'I checked this completion against its original staffing source.'}).check();
  await final.getByRole('button',{name:'Verify and close staffing follow-up'}).click();
  expect(commands).toEqual(['return','acknowledge','complete']);
  await final.getByRole('checkbox',{name:'I independently verified the stated operational task was completed.'}).check();
  await final.getByRole('button',{name:'Verify and close staffing follow-up'}).click();
  await expect(page.getByRole('alert')).toContainText('did not match this task and original staffing source');
  await expect(page.getByText('Independently verified · Receipt independent-final-receipt')).toHaveCount(0);
  await expect(final.getByRole('checkbox',{name:'I independently verified the stated operational task was completed.'})).toBeChecked();
  await final.getByRole('button',{name:'Verify and close staffing follow-up'}).click();
  await expect(page.getByText('Independently verified · Receipt independent-final-receipt')).toBeVisible();
  await expect(page.getByRole('button',{name:/Review (return|final verification)/})).toHaveCount(0);
  expect(commands).toEqual(['return','acknowledge','complete','verify','verify']);
  expect(verifyAttempts[1]).toEqual(verifyAttempts[0]);
});
