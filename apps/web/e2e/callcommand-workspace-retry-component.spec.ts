import {expect,test} from '@playwright/test';
import {build,type Plugin} from 'esbuild';
import {resolve} from 'node:path';

test('unavailable commercial workspace can recover read-only without reporting failed refresh as success',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42089',tenant='callcommand-retry-fixture';
  const root='/api/modules/callcommand-ai/product';
  // Other module pages, navigation, and theming are outside this isolated
  // component fixture. The actual setup UI, auth API client and workspace run.
  const shims: Record<string,string>={
    'next/navigation':'export const useRouter=()=>({push(){}});',
    '../components/SaasLayout':"export const colors={border:'#334155',accent:'#14b8a6',accentRed:'#ef4444',accentGreen:'#22c55e',accentYellow:'#eab308',accentPurple:'#a78bfa',bg:'#071019',bgSecondary:'#13212b',bgHover:'#263645',text:'#e2e8f0',textMuted:'#94a3b8',textDim:'#64748b'};",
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
  `},bundle:true,write:false,outfile:'workspace-retry.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')},plugins:[fixture]});
  const requests:string[]=[];let mode:'offline'|'admin'|'viewer'|'product-fail'|'malformed-product'='offline';
  const product={channels:[],profiles:[],targets:[],flows:[],rules:[],calls:[],tickets:[],leads:[],tasks:[],sessions:[],actionRuns:[],analytics:{},usage:[],providers:{telephony:{configured:true}}};
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    expect(req.method()).toBe('GET');requests.push(url.pathname);
    if(url.pathname===root+'/workspace')return mode==='product-fail'?route.fulfill({status:503,json:{error:'Synthetic product outage'}}):route.fulfill({json:mode==='malformed-product'?{...product,channels:null}:product});
    if(url.pathname===root+'/commercial/workspace'){
      if(mode==='offline')return route.fulfill({status:503,json:{error:'Synthetic commercial outage'}});
      return route.fulfill({json:{numbers:[],capabilities:{canWrite:mode!=='viewer',canAdmin:mode!=='viewer'},readiness:{realtimeConfigured:true}}});
    }
    if(url.pathname===root+'/commercial/setup')return route.fulfill({json:{order:null}});
    throw Error('Unexpected '+req.method()+' '+url.pathname);
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
  const wizard=page.getByTestId('callcommand-guided-setup');
  await wizard.getByLabel('Business name',{exact:true}).fill('Synthetic business');
  await wizard.getByLabel('What should callers know?',{exact:true}).fill('Take messages.');
  const save=wizard.getByRole('button',{name:'Save and choose a number',exact:true});
  const retry=page.getByRole('button',{name:'Retry workspace connection',exact:true});
  await expect(save).toBeDisabled();
  await expect(retry).toBeVisible();
  await expect(page.getByText('You have read-only access.',{exact:false})).toHaveCount(0);
  await retry.click();
  await expect(page.getByRole('alert')).toContainText('could not refresh');
  await expect(page.getByText('CallCommand setup and health status were refreshed.',{exact:false})).toHaveCount(0);
  await expect(save).toBeDisabled();
  mode='admin';await retry.click();
  await expect(save).toBeEnabled();
  await expect(retry).toHaveCount(0);
  await expect(wizard.getByLabel('Business name',{exact:true})).toHaveValue('Synthetic business');
  await expect(page.getByText('CallCommand setup and health status were refreshed.',{exact:false})).toBeVisible();
  await page.evaluate(()=>window.dispatchEvent(new Event('health-view')));
  const check=page.getByRole('button',{name:'Check connections',exact:true});
  const refresh=page.getByRole('button',{name:'Refresh',exact:true});
  await expect(check).toBeEnabled();
  const provider=page.getByTestId('banner-callcommand-provider');
  await expect(provider).toContainText('Twilio voice credentials configured; connection not verified');
  await expect(provider).not.toContainText('Saved number and routing checks passed');
  mode='malformed-product';await refresh.click();
  await expect(check).toBeDisabled();
  await expect(retry).toBeVisible();
  await expect(provider).toContainText('Twilio voice setup not confirmed');
  await expect(page.getByText('CallCommand setup and health status were refreshed.',{exact:false})).toHaveCount(0);
  mode='admin';await retry.click();
  await expect(check).toBeEnabled();
  mode='product-fail';await refresh.click();
  await expect(check).toBeDisabled();
  await expect(retry).toBeVisible();
  await expect(page.getByText('CallCommand setup and health status were refreshed.',{exact:false})).toHaveCount(0);
  mode='viewer';await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(check).toBeDisabled();
  await expect(page.getByText('You have read-only access.',{exact:false})).toBeVisible();
  mode='admin';await refresh.click();
  await expect(check).toBeEnabled();
  expect(requests.filter(path=>path===root+'/workspace')).toHaveLength(8);
  expect(requests.filter(path=>path===root+'/commercial/workspace')).toHaveLength(8);
});


test('390px and desktop Health separates saved AI configuration from recorded live connection and failure evidence',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42090',tenant='callcommand-health-fixture',root='/api/modules/callcommand-ai/product';
 const shims:Record<string,string>={'next/navigation':'export const useRouter=()=>({push(){}});','../components/SaasLayout':"export const colors={border:'#334155',accent:'#14b8a6',accentRed:'#ef4444',accentGreen:'#22c55e',accentYellow:'#eab308',accentPurple:'#a78bfa',bg:'#071019',bgSecondary:'#13212b',bgHover:'#263645',text:'#e2e8f0',textMuted:'#94a3b8',textDim:'#64748b'};",'./CoreSuiteWorkdayBrief':'export default function Brief(){return null;}','./OutcomeWorkflowAction':'export default function Action(){return null;}','@/lib/companion-workflow':'export function buildCallCommandWorkflowFocus(){return null;}','./VoiceRehearsal':'export function CallCommandRehearsal(){return null;}','./CallCommandSetup.module.css':'export default {};','../../../../packages/modules/registry.js':'export function getModuleByHost(){return undefined;}'};
 const fixture:Plugin={name:'unrelated-page-shims',setup(builder){builder.onResolve({filter:/.*/},args=>Object.hasOwn(shims,args.path)?{path:args.path,namespace:'fixture'}:undefined);builder.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:shims[args.path],loader:'js'}));}};
 const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import Workspace from './src/components/module-shells/CallCommandCommercialWorkspace';localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});createRoot(document.getElementById('root')!).render(<Workspace actorId="fixture" view="health" allowWrite hrefFor={x=>x}/>);`},bundle:true,write:false,outfile:'health-view.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')},plugins:[fixture]});
 const connection='2026-12-27T10:00:00.000Z',completion='2026-12-27T10:05:00.000Z',failure='2026-12-27T10:10:00.000Z';
 const line={id:'line',productMode:'general',profileId:'agent',activeFlowId:'flow',status:'active'};
 const completed={id:'complete',channelId:'line',direction:'inbound',provider:'twilio',providerCallSid:'CA'+'a'.repeat(32),status:'completed',realtimeStatus:'completed',realtimeConnectedAt:connection,completedAt:completion,subjectName:'PRIVATENAME_NOT_IN_HEALTH'};
 const practice={...completed,id:'practice',provider:'simulator',realtimeConnectedAt:failure,completedAt:'2026-12-27T10:30:00.000Z'};
 const failed={...completed,id:'failure',providerCallSid:'CA'+'b'.repeat(32),status:'completed',realtimeStatus:'failed',realtimeLastEventAt:failure,realtimeErrorCode:'CALLCOMMAND_SIP_FAILED',providerOutcome:'completed'};
 let mode:'unknown'|'healthy'|'failed'|'unknown-error'|'disabled'|'offline'='unknown';
 await page.route('**/*',async r=>{const req=r.request(),u=new URL(req.url());if(u.origin!==origin)return r.abort();if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});expect(req.headers()['x-tenant-id']).toBe(tenant);expect(req.method()).toBe('GET');
  if(u.pathname===root+'/workspace'){const calls=mode==='unknown'?[practice]:mode==='failed'?[completed,failed,practice]:mode==='unknown-error'?[completed,{...failed,realtimeErrorCode:'sk-private-secret-not-rendered',upstreamRequestId:'req_operator_only_fixture'}]:[completed,practice];return r.fulfill({json:{channels:[line],profiles:[{id:'agent',productMode:'general',status:'active',name:'Reception'}],flows:[{id:'flow',productMode:'general',status:'active',name:'Support'}],targets:[],rules:[],calls,tickets:[],leads:[],tasks:[],sessions:[],actionRuns:[],analytics:{},usage:[],providers:{telephony:{configured:true}}}});}
  if(u.pathname===root+'/commercial/workspace'){if(mode==='offline')return r.fulfill({status:503,json:{error:'Synthetic unavailable'}});return r.fulfill({json:{capabilities:{canWrite:true,canAdmin:true},numbers:[{...line,providerReady:true,providerNumberStatus:'active',providerVerifiedAt:connection,healthStatus:'healthy',healthCheckedAt:connection,billingStatus:'included'}],readiness:{realtimeConfigured:true,realtimeModel:'gpt-realtime'},runtime:{realtimeEnabled:mode!=='disabled'},realtime:{configured:true,enabled:mode!=='disabled',model:'gpt-realtime',healthStatus:mode==='unknown'?'unknown':mode==='unknown-error'?'degraded':'healthy',lastConnectedAt:mode==='unknown'?null:connection,lastErrorCode:mode==='unknown-error'?'sk-provider-key-never-render':null,upstreamRequestId:'req_operator_only_fixture'}}});}
  if(u.pathname.startsWith(root+'/calls/'))return r.fulfill({json:{call:completed,events:[],traces:[],actions:[],reports:[]}});
  throw Error('Unexpected '+u.pathname);});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});const evidence=page.getByRole('region',{name:'Live AI connection evidence'}),refresh=page.getByRole('button',{name:'Refresh',exact:true});
 await expect(evidence).toContainText('AI connection not yet verified');await expect(evidence).not.toContainText('Previous live AI connection confirmed');await expect(evidence.getByText('Not verified',{exact:true})).toHaveCount(2);await expect(page.getByText('This is not a live AI connection test.',{exact:false})).toBeVisible();
 mode='healthy';await refresh.click();await expect(evidence).toContainText('Previous live AI connection confirmed');await expect(evidence).toContainText('2026-12-27 10:00:00 UTC');await expect(evidence).toContainText('2026-12-27 10:05:00 UTC');await expect(evidence).not.toContainText('10:30:00');await expect(evidence).not.toContainText('PRIVATENAME');
 mode='failed';await refresh.click();await expect(evidence).toContainText('AI connection needs attention');await expect(evidence).toContainText('CALLCOMMAND_SIP_FAILED');await expect(evidence).toContainText('2026-12-27 10:10:00 UTC');await expect(evidence).toContainText('Carrier status alone does not verify AI delivery');await expect(evidence).not.toContainText('Previous live AI connection confirmed');
 mode='unknown-error';await refresh.click();await expect(evidence).toContainText('A provider error was recorded');await expect(evidence).not.toContainText('sk-');await expect(evidence).not.toContainText('req_operator_only_fixture');
 mode='disabled';await refresh.click();await expect(evidence).toContainText('AI calling not enabled');await expect(evidence).toContainText('2026-12-27 10:05:00 UTC');
 mode='offline';await refresh.click();await expect(evidence).toContainText('AI connection evidence unavailable');await expect(evidence).not.toContainText('2026-12-27');await expect(evidence.getByRole('link',{name:'Review real call history'})).toHaveAttribute('href','/calls');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);await page.setViewportSize({width:1440,height:900});await expect(evidence).toContainText('AI connection evidence unavailable');mode='healthy';await refresh.click();await expect(evidence).toContainText('Previous live AI connection confirmed');await expect(evidence).toContainText('2026-12-27 10:05:00 UTC');expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
