import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('phone assigned worker records inability then follow-through, independent manager closes only the staff task',async({page})=>{
 const origin='http://127.0.0.1:42644',path='/api/modules/pet-service-manager/industry-operations/completed-care-handoff';
 const [tenant,worker,manager,visitId,handoffId,firstId,secondId,closeId]=Array.from({length:8},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const date='2026-12-27',observation='water_and_condition',acknowledgedAt='2026-12-27T08:00:00.000Z';
 const base={tenantId:tenant,visitId,visitVersion:3,handoffId,date,observation,acknowledgedAt};
 const attempts:any[]=[];let closure:any=null,mode:'worker'|'manager'='worker',writes=0,reads=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {PetCompletedCareHandoff} from './src/components/industry/PetCompletedCareHandoff';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetCompletedCareHandoff tenantId="+JSON.stringify(tenant)+" visitId="+JSON.stringify(visitId)+" version={3} evidence={{date:"+JSON.stringify(date)+",observation:'water_and_condition'}} ready/>);"},
  bundle:true,write:false,outfile:'pet-followthrough-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){
   b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const user={id:location.pathname==='/worker'?"+JSON.stringify(worker)+":"+JSON.stringify(manager)+"};const auth={user,loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));
  }}]});
 const visible=()=>{
  const last=attempts.at(-1),performed=last?.water==='performed'&&last?.condition==='performed';
  return {...base,state:closure?'closed':!last?'awaiting_followthrough':performed?'awaiting_manager':'unable_open',
   attempts:attempts.map(a=>({...a,commandId:mode==='worker'?a.commandId:null,mine:mode==='worker'})),
   closure:closure?{...closure,commandId:mode==='manager'?closure.commandId:null,mine:mode==='manager'}:null,
   canRecord:mode==='worker'&&!closure&&!performed,canClose:mode==='manager'&&!closure&&!!performed};
 };
 await page.route('**/*',route=>{
  const req=route.request(),u=new URL(req.url());if(u.origin!==origin)return route.abort();
  if(['/worker','/manager'].includes(u.pathname))return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  const answer=(json:any,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private, no-store'}});
  if(u.pathname===path)return answer({visitId,visitVersion:3,date,observation,state:'acknowledged',handoffId,acknowledgedAt,canOpen:false,canAcknowledge:false});
  if(u.pathname===path+'/follow-through'&&req.method()==='POST'){
   writes++;const c=req.postDataJSON();expect(c).toMatchObject({visitId,expectedVersion:3,handoffId,confirmed:true});
   if(mode==='worker'){
    expect(c.action).toBe('record');expect(c.previousAttemptId).toBe(attempts.at(-1)?.id??null);
    expect(c.water).toBe('performed');expect(c.condition).toBe(attempts.length?'performed':'unable');
    attempts.push({id:attempts.length?secondId:firstId,previousAttemptId:c.previousAttemptId,water:c.water,condition:c.condition,
     commandId:c.commandId,recordedAt:attempts.length?'2026-12-27T08:20:00.000Z':'2026-12-27T08:10:00.000Z'});
   }else{
    expect(c.action).toBe('close');expect(c.attemptId).toBe(secondId);closure={id:closeId,attemptId:secondId,commandId:c.commandId,recordedAt:'2026-12-27T08:30:00.000Z'};
   }
   return route.abort('failed');
  }
  if(u.pathname===path+'/follow-through'){
   reads++;expect(Object.fromEntries(u.searchParams)).toEqual({visitId,expectedVersion:'3',handoffId});return answer(visible());
  }
  return answer({error:'Not available'},404);
 });
 await page.setViewportSize({width:390,height:844});
 async function open(as:'worker'|'manager'){
  mode=as;await page.goto(origin+'/'+as);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  await page.getByRole('button',{name:'Check handoff status'}).click();
  const desk=page.getByRole('region',{name:'Internal care follow-through'});
  await desk.getByRole('button',{name:'Check staff follow-through'}).click();
  return desk;
 }
 let desk=await open('worker');
 await expect(desk).toContainText('Assigned worker follow-through is still open');
 const commit=desk.getByRole('button',{name:'Record staff follow-through'});await expect(commit).toBeDisabled();
 await desk.getByRole('group',{name:'Water follow-up'}).getByRole('radio',{name:'Follow-up check/action performed'}).check();
 await expect(commit).toBeDisabled();
 await desk.getByRole('group',{name:'End-of-visit condition follow-up'}).getByRole('radio',{name:'Unable to complete follow-up'}).check();
 await expect(commit).toBeDisabled();await desk.getByRole('checkbox').check();await commit.click();
 await expect(desk).toContainText('Follow-through remains open');expect(writes).toBe(1);
 desk=await open('manager');await expect(desk).toContainText('Follow-through remains open');
 await expect(desk.getByRole('button',{name:'Close internal follow-through task'})).toHaveCount(0);
 desk=await open('worker');await expect(desk).toContainText('Previously recorded as performed');
 await desk.getByRole('group',{name:'End-of-visit condition follow-up'}).getByRole('radio',{name:'Follow-up check/action performed'}).check();
 await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Record staff follow-through'}).click();
 await expect(desk).toContainText('awaiting independent manager closure');expect(writes).toBe(2);
 desk=await open('manager');const close=desk.getByRole('button',{name:'Close internal follow-through task'});await expect(close).toBeDisabled();
 await desk.getByRole('checkbox').check();await close.click();await expect(desk).toContainText('Internal staff follow-through task closed');
 await expect(desk).toContainText(closeId);expect(writes).toBe(3);expect(reads).toBe(7);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
