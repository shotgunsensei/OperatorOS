import {expect,test} from '@playwright/test';
import {build,type Plugin} from 'esbuild';
import {resolve} from 'node:path';

test('external-help challenge resumes after reload, expires without a send, and checks only explicit input',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42090',tenant='callcommand-verify-state-fixture';
  const root='/api/modules/callcommand-ai/product';
  // Other module pages, navigation, and theming are outside this isolated
  // component fixture. The actual setup UI, auth API client and workspace run.
  const shims: Record<string,string>={
    'next/navigation':'export const useRouter=()=>({push(){}});',
    '@\/lib\/design-tokens':'export const cardStyle={},fontSize={},radius={},semantic={},space={};',
    './CoreSuiteWorkdayBrief':'export default function Brief(){return null;}',
    './OutcomeWorkflowAction':'export default function Action(){return null;}',
    '@/lib/companion-workflow':'export function buildCallCommandWorkflowFocus(){return null;}',
    './VoiceRehearsal':'export function CallCommandRehearsal(){return null;}',
    './CallCommandSetup.module.css':'export default {};',
    '../../../../packages/modules/registry.js':'export function getModuleByHost(){return undefined;}',
  };
  const fixture:Plugin={name:'unrelated-page-shims',setup(builder){
    builder.onResolve({filter:/.*/},args=>Object.hasOwn(shims,args.path)?{path:args.path,namespace:'fixture'}:undefined);
    builder.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:shims[args.path],loader:'js'}));
  }};
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Workspace from './src/components/module-shells/CallCommandCommercialWorkspace';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    const app=createRoot(document.getElementById('root')!);
    const render=(view)=>app.render(<Workspace actorId="fixture-actor" view={view} allowWrite={true} hrefFor={x=>x}/>);
    window.addEventListener('health-view',()=>render('health'));render('setup');
  `},bundle:true,write:false,outfile:'workspace-verify-state.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')},plugins:[fixture]});
  const pending={id:'fixture-pending',label:'Operations',kind:'external',status:'active',phoneMasked:'+15••••0101',
    verification:{status:'pending',expiresAt:new Date(Date.now()+120_000).toISOString(),attemptsRemaining:3,smsDeliveryConfirmed:false}};
  const fresh={id:'fixture-fresh',label:'New destination',kind:'external',status:'active',verification:{status:'not_started',expiresAt:null,attemptsRemaining:null,smsDeliveryConfirmed:false}};
  const internal={id:'fixture-internal',label:'Internal queue',kind:'queue',status:'active',verification:{status:'not_applicable',expiresAt:null,attemptsRemaining:null,smsDeliveryConfirmed:false}};
  const failed={id:'fixture-failed',label:'Prior failure',kind:'external',status:'active',verification:{status:'failed',expiresAt:null,attemptsRemaining:null,smsDeliveryConfirmed:false}};
  const verified={id:'fixture-verified',label:'After-hours team',kind:'external',status:'active',verification:{status:'verified',expiresAt:null,attemptsRemaining:null,smsDeliveryConfirmed:true}};
  const priorHours={always:false,timezone:'America/New_York',weekly:{mon:[{open:'08:00',close:'12:00'},{open:'13:00',close:'16:00'}],tue:[],wed:[],thu:[],fri:[],sat:[{open:'10:00',close:'14:00'}],sun:[]}};
  const changedHours={...priorHours,weekly:{...priorHours.weekly,sat:[{open:'10:00',close:'15:00'}]}};
  let hours=priorHours;
  const product={channels:[],profiles:[],targets:[pending,fresh,internal,failed,verified],flows:[],rules:[],calls:[],tickets:[],leads:[],tasks:[],sessions:[],actionRuns:[],analytics:{},usage:[],providers:{telephony:{configured:true}}};
  const mutations:string[]=[];
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===root+'/workspace'&&req.method()==='GET')return route.fulfill({json:product});
    if(url.pathname===root+'/commercial/workspace'&&req.method()==='GET')return route.fulfill({json:{numbers:[],capabilities:{canWrite:true,canAdmin:true},readiness:{realtimeConfigured:true}}});
    if(url.pathname===root+'/commercial/setup'&&req.method()==='GET')return route.fulfill({json:{order:null}});
    if(url.pathname===root+'/transfer-targets/fixture-pending/verification/check'&&req.method()==='POST'){
      expect(req.postDataJSON()).toEqual({code:'123456'});
      mutations.push('explicit mocked check');
      pending.verification.attemptsRemaining=2;
      return route.fulfill({status:409,json:{code:'TWILIO_VERIFY_CHALLENGE_FAILED',verification:{status:'pending',attemptsRemaining:2}}});
    }
    if(url.pathname===root+'/ticket-routing/transfer-targets/fixture-verified/availability'){
      const digest=(hours===priorHours?'a':'b').repeat(64);
      if(req.method()==='PATCH'){
        expect(req.postDataJSON()).toEqual({digest,schedule:changedHours,confirmed:true});
        hours=changedHours;mutations.push('explicit transfer schedule save');
      }else expect(req.method()).toBe('GET');
      return route.fulfill({headers:{'cache-control':'private, no-store'},json:{targetId:verified.id,label:verified.label,affectedLines:[],eligible:true,reasons:[],schedule:hours,digest:(hours===priorHours?'a':'b').repeat(64),legacyTimezoneRelative:false}});
    }
    throw Error('Unexpected '+req.method()+' '+url.pathname);
  });
  await page.clock.install();
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
  const open=async()=>{await page.getByText('Advanced setup, existing numbers, and custom routing',{exact:true}).click();};
  await open();
  const challenge=page.getByTestId('transfer-destination-fixture-pending');
  await expect(challenge).toContainText('Code pending');await expect(challenge).toContainText('3 attempts remaining');
  await expect(challenge).toContainText('SMS delivery is not confirmed');
  await expect(challenge.getByRole('button',{name:'Send code',exact:true})).toHaveCount(0);
  await expect(page.getByTestId('transfer-destination-fixture-internal').getByRole('button')).toHaveCount(0);
  await expect(page.getByTestId('transfer-destination-fixture-fresh').getByRole('button',{name:'Send code',exact:true})).toBeEnabled();
  await expect(page.getByTestId('transfer-destination-fixture-failed')).toContainText('Previous challenge failed');
  await page.reload();await page.addScriptTag({content:code.outputFiles[0].text});await open();
  await expect(challenge).toContainText('Code pending');
  expect(mutations).toEqual([]);
  await challenge.getByRole('textbox',{name:'Verification code for Operations'}).fill('123456');
  await challenge.getByRole('button',{name:'Verify',exact:true}).click();
  await expect(challenge).toContainText('2 attempts remaining');
  await expect(challenge.getByRole('textbox',{name:'Verification code for Operations'})).toHaveValue('');
  expect(mutations).toEqual(['explicit mocked check']);
  await page.clock.fastForward(125_000);
  await expect(challenge).toContainText('Code expired');
  await expect(challenge.getByRole('textbox')).toHaveCount(0);
  await expect(challenge.getByRole('button',{name:'Request new code'})).toBeEnabled();
  expect(mutations).toEqual(['explicit mocked check']);
  const destination=page.getByTestId('transfer-destination-fixture-verified');
  await destination.getByText('Schedule available hours for AI transfers',{exact:true}).click();
  await destination.getByRole('button',{name:'Load availability of After-hours team'}).click();
  await destination.getByRole('button',{name:'Review replacement transfer hours'}).click();
  await expect(destination.getByLabel('Start mon shift 1')).toHaveValue('08:00');
  await expect(destination.getByLabel('End mon shift 2')).toHaveValue('16:00');
  await expect(destination.getByLabel('Start sat shift 1')).toHaveValue('10:00');
  await destination.getByLabel('End sat shift 1').fill('15:00');
  await destination.getByRole('checkbox',{name:'I reviewed all affected lines and the replacement availability schedule.'}).check();
  await destination.getByRole('button',{name:'Save reviewed transfer hours'}).click();
  await expect(destination).toContainText('Saved human destination availability');
  expect(mutations).toEqual(['explicit mocked check','explicit transfer schedule save']);

});
