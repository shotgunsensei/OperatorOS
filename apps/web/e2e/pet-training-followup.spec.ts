import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('manager approves exact measured next session, assigned worker acknowledges on phone with read-only recovery',async({page})=>{
 const origin='http://127.0.0.1:41879',endpoint='/api/modules/pet-service-manager/industry-operations/training-followup';
 const ids=Array.from({length:10},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const [tenant,manager,worker,visitId,petId,goalId,practiceId,priorId,planId]=ids,date='2026-12-29';
 const visit={id:visitId,tenantId:tenant,kind:'service_booking',title:'Training visit',status:'booked',version:1,data:{petId,date,serviceType:'training'}};
 const records=[{id:goalId,tenantId:tenant,kind:'training_goal',title:'Door recall',status:'working',version:1,data:{petId,goalLabel:'Door recall'}},
  {id:practiceId,tenantId:tenant,kind:'homework_edition',title:'Recall',status:'approved',version:1,data:{topic:'recall',label:'Recall',revision:1}}];
 const content={visitId,visitVersion:1,visitDate:date,petId,petName:'Moss',goalId,goalVersion:1,goalLabel:'Door recall',target:80,minimum:5,action:'refine_practice',homework:{id:practiceId,version:1,edition:1,label:'Recall',instructions:'Practice short calm recalls',video:''},
  measurements:[{id:priorId,version:3,date:'2026-12-28',successes:4,attempts:5}],excluded:0,successes:4,attempts:5};
 const reviewDigest='a'.repeat(64),sourceDigest='b'.repeat(64),recordedAt='2026-12-28T19:00:00.000Z';let saved:{requestId:string;acknowledgedAt:string|null;returned?:{at:string;reason:string}}|null=null,writes=0,acks=0,returns=0,reads=0,role='manager';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {PetTrainingFollowup as Desk} from './src/components/industry/PetTrainingFollowup';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<Desk tenantId={"+JSON.stringify(tenant)+"} visit={"+JSON.stringify(visit)+"} records={"+JSON.stringify(records)+"} manager={location.pathname==='/manager'} ready/>);"},
  bundle:true,write:false,outfile:'pet-training-followup-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'\"test\"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-identity',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:location.pathname==='/manager'?"+JSON.stringify(manager)+":"+JSON.stringify(worker)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(['/manager','/worker'].includes(url.pathname))return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private, no-store'}});
  const current=()=>({tenantId:tenant,planId,requestId:saved!.requestId,reviewDigest,recordedAt,revision:1,content,acknowledgedAt:saved!.acknowledgedAt,returned:saved!.returned??null,canAcknowledge:role==='worker'&&!saved!.acknowledgedAt&&!saved!.returned});
  const selection={visitId,visitVersion:1,goalId,goalVersion:1,action:'refine_practice',homeworkId:practiceId,homeworkVersion:1};
  if(url.pathname===endpoint+'/preview'){expect(req.postDataJSON()).toEqual(selection);return answer({tenantId:tenant,content,reviewDigest,sourceDigest,revision:1});}
  if(url.pathname===endpoint+'/record'){writes++;const cmd=req.postDataJSON();expect(cmd).toEqual({...selection,requestId:cmd.requestId,reviewDigest,confirmed:true});saved={requestId:cmd.requestId,acknowledgedAt:null};return route.abort('failed');}
  if(url.pathname===endpoint+'/receipt'){reads++;return answer({tenantId:tenant,state:'recorded',planId,requestId:saved!.requestId,reviewDigest,revision:1,recordedAt,content});}
  if(url.pathname===endpoint+'/return'){returns++;expect(role).toBe('worker');expect(req.postDataJSON()).toEqual({visitId,visitVersion:1,planId,reviewDigest,reason:'goal_needs_clarification',confirmed:true});saved!.returned={at:recordedAt,reason:'goal_needs_clarification'};return route.abort('failed');}
  if(url.pathname===endpoint+'/acknowledge'){acks++;expect(role).toBe('worker');expect(req.postDataJSON()).toEqual({visitId,visitVersion:1,planId,reviewDigest,confirmed:true});saved!.acknowledgedAt=recordedAt;return route.abort('failed');}
  if(url.pathname===endpoint)return answer(saved?current():{tenantId:tenant,state:'none'});return answer({},404);
 });
 const enter=async(who:string)=>{role=who;await page.goto(origin+'/'+who);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});await page.locator('summary').filter({hasText:'Training follow-up plan and assigned worker acknowledgement'}).click();};
 await page.setViewportSize({width:1280,height:900});await enter('manager');
 await page.getByLabel('Current working goal').selectOption(goalId+':1');await page.getByLabel('Next session focus').selectOption('refine_practice');await page.getByLabel('Current approved practice').selectOption(practiceId+':1');await page.getByRole('button',{name:'Review measured progress and next visit'}).click();
 const plan=page.getByRole('region',{name:'Reviewed training follow-up details'});await expect(plan).toContainText('4/5 observed successes');await expect(plan).toContainText('approved edition 1');
 await expect(page.getByRole('button',{name:'Approve next-session plan'})).toBeDisabled();await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Approve next-session plan'}).click();
 await expect(page.getByRole('status')).toContainText('Exact next-session plan approved');expect(writes).toBe(1);expect(reads).toBe(1);
 await page.setViewportSize({width:390,height:844});await enter('worker');await page.getByRole('button',{name:'Open current approved plan'}).click();await expect(plan).toContainText('Practice short calm recalls');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);await expect(page.getByLabel('Current working goal')).toHaveCount(0);
 await page.getByRole('button',{name:'I reviewed this exact training plan'}).click();await expect(page.getByRole('status')).toContainText('Exact assigned-worker acknowledgement recorded');expect(acks).toBe(1);expect(writes).toBe(1);
 // Reopen a separately approved fixture plan pending its first response.
 saved={requestId:ids[9],acknowledgedAt:null};
 await enter('worker');await page.getByRole('button',{name:'Open current approved plan'}).click();
 await page.getByLabel('Reason for returning training plan').selectOption('goal_needs_clarification');
 await page.getByRole('button',{name:'Return exact training plan for revision'}).click();
 await expect(page.getByRole('status')).toContainText('Exact training plan returned for manager revision');expect(returns).toBe(1);
 await expect(page.getByRole('button',{name:'I reviewed this exact training plan'})).toHaveCount(0);
 await enter('manager');await page.getByRole('button',{name:'Open current approved plan'}).click();
 await expect(page.getByText('Returned for revision: Goal needs clarification',{exact:false})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
