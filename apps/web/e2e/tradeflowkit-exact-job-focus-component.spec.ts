import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..');
test('exact job route isolates selected job outside the global results and retains native workflow stages',async({page})=>{
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';import React,{useState,useEffect} from 'react';
    import Operations from './src/components/module-shells/TradeFlowKitOperations';
    function App(){const [id,setId]=useState(location.pathname.split('/')[2]);useEffect(()=>{const f=()=>setId(location.pathname.split('/')[2]);addEventListener('popstate',f);return()=>removeEventListener('popstate',f)},[]);return <Operations tenantKey="fixture" canWrite={location.hash!=='#read-only'} canManage={false} view="jobs" recordId={id} routePrefix=""/>}createRoot(document.querySelector('main')).render(<App/>);
  `},bundle:true,write:false,outdir:resolve(web,'test-results/job-focus'),jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'fixture',setup(plugin){
    plugin.onResolve({filter:/^@\/lib\/auth$|^next\/link$|^\.\/OutcomeWorkflowAction$/},args=>({path:args.path,namespace:'fixture'}));
    plugin.onLoad({filter:/.*/,namespace:'fixture'},args=>{
      if(args.path==='next/link')return {contents:'export default function Link(props){return <a {...props}/>}',loader:'jsx',resolveDir:web};
      if(args.path==='./OutcomeWorkflowAction')return {contents:'export default function UnusedOutcome(){return null}'};
      return {contents:`const job=(id,title)=>({id,customerId:'customer',title,number:2,status:'scheduled',priority:'normal',version:4,description:'Synthetic job',workflowStageId:'stage-1'});let exact=job('outside','Selected older job');const other=job('neighbor','Unrelated customer job');const customer={id:'customer',name:'Exact customer',version:1};
        export const getActiveTenantId=()=> 'fixture'; export const moduleShellApi={tradeflowkit:{revenuePage:async()=>({items:[customer],nextCursor:null}),revenueRecord:async()=>({item:customer}),createJob:async(input,key)=>{window.creates=(window.creates||[]).concat({input,key});if(window.creates.length===1)throw Error('Response lost');return {...job('new-job',input.title),customerId:input.customerId,version:1}},operations:async()=>{window.globalReads=(window.globalReads||0)+1;return {jobs:[other],tasks:[],payments:[],settings:null,metrics:{leads:0,jobs:1,tasks:0,completed_tasks:0,invoiced_cents:'0',collected_cents:'0',outstanding_cents:'0'},pagination:{limit:100,offset:0,returned:1}}},job:async(id)=>{if(id==='denied')throw {status:403,error:'Forbidden'};if(id==='mismatch')return {job:other,tasks:[]};if(id==='new-job'){if(!window.readFailed){window.readFailed=true;throw Error('Read unavailable')}return {job:{...job('new-job','Direct service job'),version:1},tasks:[]}}return {job:id==='outside'?exact:other,tasks:[]}},savedViews:async()=>({savedViews:[]}),workflows:async()=>{if(window.failWorkflow)throw Error('Workflow list unavailable');return [{id:'wf',entityType:'job',name:'Service',stages:[{id:'stage-1',name:'Scheduled'},{id:'stage-2',name:'Done'}]}]},transitionJobWorkflow:async(id,stage,version)=>{window.writes=(window.writes||[]).concat({id,stage,version});exact={...exact,version:5,workflowStageId:'stage-2',status:'done'};return exact;}}};`};
    });
  }}]});
  const origin='http://127.0.0.1:42644';await page.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();if(u.pathname.endsWith('/attachments'))return r.fulfill({json:{attachments:[]}});return r.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><main></main>'});});
  async function mount(path:string){await page.goto(origin+path);for(const f of bundle.outputFiles){if(f.path.endsWith('.css'))await page.addStyleTag({content:f.text});else if(f.path.endsWith('.js'))await page.addScriptTag({content:f.text});}}
  await page.setViewportSize({width:390,height:844});await mount('/jobs/outside');
  await expect(page.getByTestId('tradeflowkit-job-outside')).toBeVisible();
  await expect(page.getByText('Unrelated customer job',{exact:true})).toHaveCount(0);
  const stage=page.getByLabel('Workflow stage for Selected older job');await expect(stage).toHaveValue('stage-1');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await page.evaluate(()=> (window as any).globalReads||0)).toBe(0);
  await stage.selectOption('stage-2');await expect(stage).toHaveValue('stage-2');await expect(page.getByTestId('tradeflowkit-job-outside')).toContainText('done');
  expect(await page.evaluate(()=> (window as any).writes)).toEqual([{id:'outside',stage:'stage-2',version:4}]);
  await page.evaluate(()=>{history.pushState({},'','/jobs/mismatch');dispatchEvent(new PopStateEvent('popstate'));});
  await expect(page.getByRole('alert')).toContainText('requested job');await expect(page.getByLabel('Workflow stage for Selected older job')).toHaveCount(0);await expect(page.getByText('Unrelated customer job',{exact:true})).toHaveCount(0);
  await page.evaluate(()=>{history.pushState({},'','/jobs/denied');dispatchEvent(new PopStateEvent('popstate'));});
  await expect(page.getByRole('alert')).toContainText('Forbidden');await expect(page.getByTestId('tradeflowkit-job-outside')).toHaveCount(0);
  await page.evaluate(()=>{(window as any).failWorkflow=true;history.pushState({},'','/jobs/outside');dispatchEvent(new PopStateEvent('popstate'));});
  await expect(page.getByTestId('tradeflowkit-job-outside')).toBeVisible();await expect(page.getByText('Workflow list unavailable',{exact:false})).toBeVisible();await expect(stage).toHaveCount(0);
  await page.evaluate(()=>{(window as any).failWorkflow=false;});await page.getByRole('button',{name:'Retry workflow stages'}).click();await expect(stage).toHaveValue('stage-2');
  await page.evaluate(()=>{history.pushState({},'','/jobs');dispatchEvent(new PopStateEvent('popstate'));});await expect(page.getByTestId('tradeflowkit-job-neighbor')).toBeVisible();await expect(stage).toHaveCount(0);
  const newJob=page.getByRole('button',{name:'New job',exact:true});await expect(newJob).toBeVisible();
  expect((await newJob.boundingBox())?.height).toBeGreaterThanOrEqual(44);await newJob.click();
  const form=page.getByTestId('tradeflowkit-job-create');await form.getByLabel('Job customer',{exact:true}).selectOption('customer');
  await form.getByLabel('Job title',{exact:true}).fill('Direct service job');await form.getByRole('button',{name:'Add job',exact:true}).click();
  await expect(form.getByRole('alert')).toContainText('not confirmed');await expect(form.getByLabel('Job title',{exact:true})).toBeDisabled();
  await form.getByRole('button',{name:'Retry same request'}).click();await expect(form.getByRole('alert')).toContainText('not confirmed');
  await expect(form.getByRole('link',{name:'Open job'})).toHaveCount(0);await form.getByRole('button',{name:'Verify saved job'}).click();
  await expect(form.getByRole('link',{name:'Open job'})).toHaveAttribute('href','/jobs/new-job');
  const creates=await page.evaluate(()=> (window as any).creates);expect(creates).toHaveLength(2);expect(creates[1]).toEqual(creates[0]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await mount('/jobs#read-only');await expect(page.getByRole('button',{name:'New job',exact:true})).toHaveCount(0);
  await page.setViewportSize({width:1440,height:1000});await mount('/jobs/outside#read-only');await expect(stage).toBeDisabled();
  await expect(page.getByRole('link',{name:'Back to Jobs'})).toHaveAttribute('href','/jobs');
});
