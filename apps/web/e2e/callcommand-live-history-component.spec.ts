import {expect,test} from '@playwright/test';
import {build,type Plugin} from 'esbuild';
import {resolve} from 'node:path';
test('390px and desktop customer history separates genuine carrier and AI outcomes, including legacy failure and honest empty/recovery',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42644',tenant='callcommand-live-fixture',root='/api/modules/callcommand-ai/product';
 const shims:Record<string,string>={'next/navigation':'export const useRouter=()=>({push(){}});','../components/SaasLayout':"export const colors={border:'#334155',accent:'#14b8a6',accentRed:'#ef4444',accentGreen:'#22c55e',accentYellow:'#eab308',accentPurple:'#a78bfa',bg:'#071019',bgSecondary:'#13212b',bgHover:'#263645',text:'#e2e8f0',textMuted:'#94a3b8',textDim:'#64748b'};",'./CoreSuiteWorkdayBrief':'export default function Brief(){return null;}','./OutcomeWorkflowAction':'export default function Action(){return null;}','@/lib/companion-workflow':'export function buildCallCommandWorkflowFocus(){return null;}','./VoiceRehearsal':'export function CallCommandRehearsal(){return null;}','./CallCommandSetup.module.css':'export default {};','../../../../packages/modules/registry.js':'export function getModuleByHost(){return undefined;}'};
 const plugin:Plugin={name:'unrelated-page-shims',setup(b){b.onResolve({filter:/.*/},a=>Object.hasOwn(shims,a.path)?{path:a.path,namespace:'fixture'}:undefined);b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:shims[a.path],loader:'js'}));}};
 const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import Workspace from './src/components/module-shells/CallCommandCommercialWorkspace';localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});const root=createRoot(document.getElementById('root')!);const render=(id,view='calls')=>root.render(<Workspace key={id||view} actorId="fixture" view={view} recordId={id} allowWrite hrefFor={x=>x}/>);window.addEventListener('record',e=>render(e.detail));window.addEventListener('view',e=>render(undefined,e.detail));render();`},bundle:true,write:false,outfile:'live-history.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')},plugins:[plugin]});
 const sim={id:'simulation',channelId:'line',provider:'simulator',direction:'inbound',status:'completed',subjectName:'Practice only'};
 const real={id:'failed-live',channelId:'line',provider:'twilio',providerCallSid:'CA'+'a'.repeat(32),direction:'inbound',status:'in_progress',realtimeStatus:'failed',realtimeErrorCode:'CALLCOMMAND_REALTIME_ACCEPT_DECLINED',realtimeConnectedAt:null,terminalReconciledAt:null,providerOutcome:null,subjectName:'Recorded inbound failure',summary:null};
 const reconciled={...real,id:'reconciled-failed',providerCallSid:'CA'+'d'.repeat(32),status:'failed',realtimeErrorCode:'CALLCOMMAND_SIP_FAILED',terminalReconciledAt:'2026-12-27T19:28:55Z',providerOutcome:'completed',subjectName:'Recorded carrier completion with AI failure',summary:'AI conversation could not start'};
 const afterConnection={...real,id:'after-connection',channelId:'external',providerCallSid:'CA'+'e'.repeat(32),realtimeConnectedAt:'2026-12-27T19:28:41Z',realtimeErrorCode:'PRIVATE-SYNTHETIC-UNKNOWN-REFERENCE',subjectName:'Recorded connection then failure'};
 const missingSid={...real,id:'missing-sid',providerCallSid:' ',subjectName:'Fake provider record'};
 const unfinished={...real,id:'unfinished-live',providerCallSid:'CA'+'b'.repeat(32),status:'in_progress',realtimeStatus:'pending',realtimeErrorCode:null,subjectName:'Recorded ongoing call',summary:null};
 const outbound={...real,id:'outbound-live',providerCallSid:'CA'+'c'.repeat(32),direction:'outbound',status:'completed',realtimeStatus:'disabled',realtimeErrorCode:null,subjectName:'Recorded support callback',summary:null};
 const now='2026-12-26T10:00:00Z';
 let line={id:'line',version:1,productMode:'general',name:'Owned business line',phoneMasked:'***4491',status:'active',lifecycleState:'ACTIVE',providerReady:true,providerNumberStatus:'active',providerVerifiedAt:now,healthStatus:'healthy',healthCheckedAt:now,profileId:'agent',profileReady:true,activeFlowId:'support',workflowReady:true,billingStatus:'included'};
 const external={...line,id:'external',name:'External business line',phoneMasked:'***3332',status:'inactive',lifecycleState:'ACTION_REQUIRED',healthStatus:'unknown',activeFlowId:'reception'};
 const profile={id:'agent',productMode:'general',status:'active',name:'Fixture receptionist'};
 const profiles=[profile,{id:'replacement',productMode:'general',status:'active',name:'Replacement receptionist'}];
 const flows=[{id:'support',productMode:'general',status:'active',name:'Support desk',version:1,activeVersion:1},{id:'reception',productMode:'general',status:'active',name:'Reception workflow',version:1,activeVersion:1},{id:'unassigned',productMode:'general',status:'active',name:'Unused sales workflow',version:1,activeVersion:1}];
 const requests:string[]=[];let mode='sim-only',writes=0;
 await page.route('**/*',async route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});expect(req.headers()['x-tenant-id']).toBe(tenant);requests.push(url.pathname+url.search);
  if(url.pathname===root+'/channels/line'&&req.method()==='PATCH'){expect(req.postDataJSON()).toEqual({profileId:'replacement',activeFlowId:'unassigned',expectedVersion:1});writes++;line={...line,version:2,profileId:'replacement',activeFlowId:'unassigned'};return route.fulfill({json:{channel:line}});}
  if(url.pathname===root+'/flows/support/archive'&&req.method()==='POST'){expect(req.postDataJSON()).toEqual({});writes++;flows[0].status='archived';return route.fulfill({json:{id:'support',archived:true}});}
  expect(req.method()).toBe('GET');
  if(url.pathname===root+'/workspace'){expect(url.searchParams.get('history')).toBe('live');if(mode==='offline')return route.fulfill({status:503,json:{error:'Synthetic disconnected history'}});return route.fulfill({json:{channels:[line,external],profiles,targets:[],flows,rules:[],calls:mode==='sim-only'?[sim,missingSid]:mode==='capped'?[real,reconciled,outbound]:[sim,missingSid,real,reconciled,afterConnection,unfinished,outbound],tickets:[],leads:[],tasks:[],sessions:[],actionRuns:[],analytics:{},usage:[],providers:{telephony:{configured:true}}}});}
  if(url.pathname===root+'/commercial/workspace')return route.fulfill({json:{numbers:[line,external],capabilities:{canWrite:true,canAdmin:true}}});
  if(url.pathname.startsWith(root+'/ticket-routing/calls/'))return route.fulfill({json:{callId:url.pathname.split('/').at(-1),sourceVersion:'2026-12-27T00:00:00.000Z',destination:'none',canExternalReview:false}});
  if(url.pathname.startsWith(root+'/calls/')){expect(url.searchParams.get('history')).toBe('live');const id=url.pathname.split('/').at(-1);if(id==='simulation')return route.fulfill({status:404,json:{error:'Live call not found.'}});return route.fulfill({json:{call:[real,reconciled,afterConnection,outbound,unfinished,missingSid].find(item=>item.id===id)??unfinished,events:id===reconciled.id?[{id:'sip-outcome',eventType:'provider.twilio.sip_leg',safePayload:{outcome:'failed',sipResponseCode:'400',carrierErrorCode:'13224',aiConnectionConfirmed:false}},{id:'ai-rejection',eventType:'provider.openai_realtime.incoming_rejected',safePayload:{code:'CALLCOMMAND_REALTIME_ACCEPT_FAILED',providerStatus:400}}] : id===afterConnection.id ? [{id:'unsafe-event',eventType:'provider.openai_realtime.incoming_rejected',safePayload:{code:'PRIVATE-SYNTHETIC-UNKNOWN-REFERENCE',providerStatus:'PRIVATE-SYNTHETIC-UNKNOWN-HTTP'}},{id:'unsafe-sip',eventType:'provider.twilio.sip_leg',safePayload:{outcome:'PRIVATE-SYNTHETIC-OUTCOME',sipResponseCode:'PRIVATE-SYNTHETIC-SIP',carrierErrorCode:'PRIVATE-SYNTHETIC-CARRIER'}}] : [],traces:[],actions:[],reports:[]}});}
  throw Error('Unexpected '+url.pathname);});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
 const history=page.locator('#callcommand-calls');await expect(history).toContainText('No live calls recorded yet');await expect(history).not.toContainText('Practice only');await expect(page.getByTestId('button-callcommand-place-test-call')).toHaveCount(0);
 mode='live';await page.getByRole('button',{name:'Refresh call history'}).click();
 const legacy=history.getByRole('button',{name:/Recorded inbound failure/});
 await expect(legacy).toBeVisible();await expect(history.getByRole('button',{name:/Recorded ongoing call/})).toBeVisible();
 await expect(legacy).toContainText('AI connection failed');await expect(legacy).toContainText('Carrier end not confirmed');await expect(legacy).not.toContainText('In progress');
 await expect(history).not.toContainText('Practice only');await expect(history).not.toContainText('Fake provider record');
 await history.getByRole('searchbox').fill('connection failed');await expect(legacy).toBeVisible();await expect(history.getByRole('button',{name:/Recorded ongoing call/})).toHaveCount(0);
 await history.getByRole('searchbox').fill('');
 await expect(history.getByRole('button',{name:/Recorded support callback/})).toBeVisible();await history.getByRole('button',{name:/Recorded support callback/}).click();await expect(history.getByRole('heading',{name:'Recorded support callback'})).toBeVisible();
 await legacy.click();await expect(history.getByRole('heading',{name:'Recorded inbound failure'})).toBeVisible();
 await expect(history).toContainText('No AI conversation was confirmed for this call.');await expect(history).toContainText('A final carrier status has not been recorded.');
 await expect(history).toContainText('Support reference: CALLCOMMAND_REALTIME_ACCEPT_DECLINED');await expect(history).toContainText('Assigned phone line: Owned business line (***4491)');
 await expect(history.getByRole('link',{name:'Review phone numbers'})).toHaveAttribute('href','/numbers');await expect(history.getByRole('link',{name:'Review connection health'})).toHaveAttribute('href','/health');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
 await page.setViewportSize({width:1440,height:900});await expect(legacy).toBeVisible();await expect(history).toContainText('A final carrier status has not been recorded.');
 const terminal=history.getByRole('button',{name:/Recorded carrier completion with AI failure/});await expect(terminal).toContainText('Carrier outcome: Completed');await expect(terminal).toContainText('AI connection failed');await terminal.click();
 await expect(history.getByRole('heading',{name:'Recorded carrier completion with AI failure'})).toBeVisible();await expect(history).not.toContainText('A final carrier status has not been recorded.');
 await expect(history).toContainText('SIP 400');await expect(history).toContainText('carrier 13224');await expect(history).toContainText('provider HTTP 400');await expect(history).toContainText('AI conversation not confirmed');
 const connected=history.getByRole('button',{name:/Recorded connection then failure/});await expect(connected).toContainText('AI failed after connection');await connected.click();
 await expect(history.getByRole('heading',{name:'Recorded connection then failure'})).toBeVisible();await expect(history).toContainText('The AI connection was confirmed before the failure.');await expect(history).toContainText('Specific failure reference unavailable.');await expect(history).toContainText('Assigned phone line: External business line (***3332)');await expect(history).not.toContainText('PRIVATE-SYNTHETIC');
 await page.setViewportSize({width:390,height:844});await expect(history).toContainText('Specific failure reference unavailable.');expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
 await history.getByRole('button',{name:/Recorded ongoing call/}).click();await expect(history.getByRole('heading',{name:'Recorded ongoing call'})).toBeVisible();
 // A refresh may return a different capped list. Never switch the active review.
 mode='capped';await history.getByRole('button',{name:'Refresh call history'}).click();
 await expect(history).toContainText('No different call has been selected.');
 await expect(history.getByRole('heading',{name:'Recorded inbound failure'})).toHaveCount(0);
 mode='live';await history.getByRole('button',{name:'Retry selected call'}).click();
 await expect(history.getByRole('heading',{name:'Recorded ongoing call'})).toBeVisible();
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('record',{detail:'simulation'})));await expect(history).toContainText('This live call record is not available.');await expect(history).not.toContainText('Practice only');await expect(history.getByRole('heading',{name:'Recorded inbound failure'})).toHaveCount(0);
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('view',{detail:'numbers'})));
 const owned=page.locator('article').filter({hasText:'Owned business line'}), unready=page.locator('article').filter({hasText:'External business line'});
 await expect(owned).toContainText('Assigned; saved line checks ready');await expect(owned).toContainText('Receptionist: Fixture receptionist');await expect(owned).toContainText('Workflow: Support desk');
 await expect(unready).toContainText('Not ready for a verified live conversation');await expect(unready).toContainText('Workflow: Reception workflow');await expect(page.getByText('There is no organization-wide default.',{exact:false})).toBeVisible();
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('view',{detail:'workflows'})));
 const published=page.getByRole('heading',{name:'Published workflows'}).locator('xpath=ancestor::section[1]');
 await expect(published).toContainText('Owned business line (***4491): Assigned; saved line checks ready');
 await expect(published).toContainText('External business line (***3332): Assigned; line checks not ready');
 await expect(published).toContainText('Unassigned'); const assigned=page.getByRole('region',{name:'Current incoming call assignments'});
 await assigned.getByLabel('Choose phone line to change').selectOption('line');
 await expect(assigned.getByLabel('Receptionist for this number')).toHaveValue('agent');
 await expect(assigned.getByLabel('Workflow for this number')).toHaveValue('support');
 await expect(published.getByRole('button',{name:'Archive workflow Support desk'})).toHaveCount(0);
 await assigned.getByLabel('Receptionist for this number').selectOption('replacement');
 await assigned.getByLabel('Workflow for this number').selectOption('unassigned');
 await assigned.getByRole('button',{name:'Save selected phone line assignment'}).click();
 await expect(assigned.getByLabel('Receptionist for this number')).toHaveValue('replacement');
 await expect(published.getByRole('button',{name:'Archive workflow Support desk'})).toBeVisible();
 await published.getByRole('button',{name:'Archive workflow Support desk'}).click();
 await published.getByRole('button',{name:'Confirm archive workflow'}).click();
 await expect(published.getByText('Archived workflows (1)')).toBeVisible();
 await expect(published.getByRole('button',{name:'Archive workflow Unused sales workflow'})).toHaveCount(0);
 expect(writes).toBe(2);
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('record',{detail:'simulation'})));await expect(history).toContainText('This live call record is not available.');
 mode='offline';await page.getByRole('button',{name:'Refresh call history'}).click();await expect(page.getByRole('alert')).toContainText('could not refresh');expect(requests.some(x=>x.endsWith('/calls/simulation?history=live'))).toBe(true);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});


test('390px workflow selects ticket destination and confirms exact external preview with lost receipt recovery',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42645',tenant='callcommand-ticket-fixture',root='/api/modules/callcommand-ai/product/ticket-routing';
 const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {TicketRoutingSettings,TicketRouteChoice} from './src/components/module-shells/CallCommandTicketRouting';localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});function App(){const [choice,setChoice]=useState('all');const [call,setCall]=useState(false);return <><TicketRoutingSettings lines={[{id:'line',name:'Support line',phoneMasked:'***1234',activeFlowId:'flow',status:'active'}]} flows={[{id:'flow',name:'Reception',status:'active',activeVersion:1}]} canAdmin/><button onClick={()=>setCall(true)}>Open recorded call</button>{call&&<TicketRouteChoice callId="call" canWrite summary="Synthetic private summary" onChoice={setChoice}/>}<p data-testid="native-choice">{choice}</p></>};createRoot(document.getElementById('root')!).render(<App/>);`},bundle:true,write:false,outfile:'ticket-route.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
 let saved=false,queued=0,reads=0;const lineReview={reviewDigest:'b'.repeat(64),affectedLines:[{id:'line',name:'Support line',version:1,lifecycleState:'ACTIVE'},{id:'second',name:'Second shared line',version:1,lifecycleState:'ACTIVE'}]},digest='a'.repeat(64),sourceVersion='2026-12-27T00:00:00.000Z';
 await page.route('**/*',async r=>{const req=r.request(),url=new URL(req.url());if(url.origin!==origin)return r.abort();if(url.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});expect(req.headers()['x-tenant-id']).toBe(tenant);
  if(url.pathname===root+'/flows/flow/1'){if(req.method()==='GET')return r.fulfill({json:{flowId:'flow',flowVersion:1,configuration:{revision:0,destination:'none',email:null,endpointId:null,endpointVersion:null},endpoints:[],lineReview}});expect(req.method()).toBe('PUT');expect(req.postDataJSON()).toEqual({expectedRevision:0,destination:'email',email:'intake@example.invalid',endpointId:null,endpointVersion:null,selectedLineId:'line',lineReviewDigest:lineReview.reviewDigest});saved=true;return r.fulfill({json:{flowId:'flow',flowVersion:1,configuration:{revision:1,destination:'email',email:'intake@example.invalid',endpointId:null,endpointVersion:null},lineReview}});}
  if(url.pathname===root+'/calls/call')return r.fulfill({json:{callId:'call',flowId:'flow',flowVersion:1,sourceVersion,destination:saved?'email':'none',canExternalReview:saved,canCheckExternalReceipt:true,callerIdentity:{outcome:'code_matched',name:'Synthetic Caller',company:'Example Company',email:'caller@example.invalid'}}});
  if(url.pathname===root+'/calls/call/preview'){expect(req.method()).toBe('POST');const payload=req.postDataJSON();expect(payload).toEqual({text:'Redacted request',sourceVersion,...(payload.includeIdentity?{includeIdentity:true}:{})});return r.fulfill({json:{callId:'call',previewDigest:digest,delivery:{channel:'email',destination:'intake@example.invalid',subject:'CallCommand ticket request',body:payload.includeIdentity?'Redacted request | caller@example.invalid':'Redacted request'}}});}
  if(url.pathname===root+'/calls/call/queue'){queued++;expect(req.postDataJSON()).toEqual({text:'Redacted request',sourceVersion,previewDigest:digest,confirmed:true,includeIdentity:true});return r.abort();}
  if(url.pathname===root+'/calls/call/delivery-state'){expect(req.method()).toBe('GET');return r.fulfill({json:{callId:'call',receiptId:'receipt',deliveryId:'delivery',destination:'email',originalOutcome:'queued',transportStatus:'recorded',attempts:1,maxAttempts:1,updatedAt:sourceVersion,transportAcceptedAt:null,remoteTicketConfirmed:false}});}
  if(url.pathname===root+'/calls/call/receipt'){reads++;expect(req.method()).toBe('GET');return r.fulfill({json:{callId:'call',receiptId:'receipt',deliveryId:'delivery',destination:'email',outcome:'queued',previewDigest:digest}});}
  throw Error('Unexpected '+url.pathname);});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
 const settings=page.getByRole('region',{name:'Preferred ticket destination'});await expect(settings.getByLabel('Phone line for ticket routing')).toHaveValue('line');await expect(settings).toContainText('Current saved destination: Choose manually / no preferred destination');await settings.getByLabel('Where should reviewed ticket requests go?').selectOption('webhook');await expect(settings.getByRole('link',{name:'Open signed API connection setup'})).toHaveAttribute('href','/app?page=tenant-shared-services&setup=callcommand-ticket#webhook-management');await settings.getByRole('button',{name:'Refresh configured API endpoints'}).click();await expect(settings.getByRole('status')).toContainText('Endpoint list refreshed');await settings.getByLabel('Where should reviewed ticket requests go?').selectOption('email');await settings.getByLabel('External ticket intake email').fill('intake@example.invalid');await expect(settings.getByText('Second shared line',{exact:true})).toBeVisible();await expect(settings.getByRole('button',{name:'Save preferred ticket destination'})).toBeDisabled();await settings.getByLabel('I reviewed this destination for all listed business numbers.').check();await settings.getByRole('button',{name:'Save preferred ticket destination'}).click();await expect(settings.getByRole('status')).toContainText('No ticket or message was created');expect(queued).toBe(0);await expect(settings).toContainText('Current saved destination: External ticket intake by email');
 await page.getByRole('button',{name:'Open recorded call'}).click();const picker=page.getByRole('region',{name:'Choose ticket destination'});await expect(picker.getByLabel('Ticket destination')).toHaveValue('email');
 await picker.getByLabel('Ticket destination').selectOption('techdeck');await expect(page.getByTestId('native-choice')).toHaveText('techdeck');await expect(picker.getByRole('button',{name:'Preview exact external request'})).toHaveCount(0);await picker.getByLabel('Ticket destination').selectOption('email');
 await picker.getByLabel('Reviewed redacted summary').fill('Redacted request');await picker.getByRole('button',{name:'Preview exact external request'}).click();await expect(picker).toContainText('intake@example.invalid');expect(queued).toBe(0);await expect(picker.getByRole('button',{name:'Queue reviewed external ticket request'})).toBeDisabled();await expect(picker.getByLabel(/Include the matched business contact/)).not.toBeChecked();await picker.getByLabel(/Include the matched business contact/).check();await picker.getByRole('button',{name:'Preview exact external request'}).click();await expect(picker.locator('pre')).toContainText('caller@example.invalid');await picker.getByLabel(/I reviewed the exact destination/).check();await picker.getByRole('button',{name:'Queue reviewed external ticket request'}).click();await expect(picker.getByRole('status')).toContainText('unconfirmed');await picker.getByRole('button',{name:'Check original ticket request receipt'}).click();await expect(picker).toContainText('Delivery and remote ticket creation are not confirmed');expect(queued).toBe(1);expect(reads).toBe(1);await picker.getByText('Original external ticket delivery',{exact:true}).click();await picker.getByRole('button',{name:'Check actual external delivery status'}).click();await expect(picker.getByText('Recorded in test mode; nothing was delivered externally.')).toBeVisible();await expect(picker.getByText('Remote ticket creation is not verified.')).toBeVisible();expect(queued).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);await page.setViewportSize({width:1440,height:900});await expect(picker).toContainText('Delivery and remote ticket creation are not confirmed');
});

test('Security Confirmation at 390px creates a caller association and enables the exact workflow revision',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42646',tenant='callcommand-security-fixture',root='/api/modules/callcommand-ai/product/security-confirmation';
 const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import {CallCommandSecurityConfirmation} from './src/components/module-shells/CallCommandSecurityConfirmation';localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});createRoot(document.getElementById('root')!).render(<CallCommandSecurityConfirmation canAdmin/>);`},bundle:true,write:false,outfile:'security-confirmation.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
 let associations:Array<Record<string,unknown>>=[],enabled=false,revision=0,writes=0,stale=false,flowVersion=7;
 await page.route('**/*',async r=>{const req=r.request(),url=new URL(req.url());if(url.origin!==origin)return r.abort();if(url.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});expect(req.headers()['x-tenant-id']).toBe(tenant);
  if(url.pathname===root&&req.method()==='GET')return r.fulfill({json:{name:'Security Confirmation',associations,lines:[{id:'line',name:'Support line',phoneMasked:'***1234',flowId:'flow',flowName:'Reception',flowVersion,revision,enabled,configurationState:stale?'workflow-changed':enabled?'enabled':'disabled'}]}});
  if(url.pathname===root+'/associations'){expect(req.method()).toBe('POST');expect(req.postDataJSON()).toEqual({name:'Synthetic Caller',email:'caller@example.invalid',company:'Fixture Company',code:'061392',expectedRevision:0});writes++;associations=[{id:'association',revision:1,status:'active',name:'Synthetic Caller',email:'caller@example.invalid',company:'Fixture Company'}];return r.fulfill({json:associations[0]});}
  if(url.pathname===root+'/lines/line'){expect(req.postDataJSON()).toEqual({enabled:!stale,expectedRevision:revision,flowId:'flow',flowVersion});writes++;enabled=!stale;stale=false;revision++;return r.fulfill({json:{id:'line',revision,enabled}});}
  if(url.pathname===root+'/associations/association/revoke'){expect(req.postDataJSON()).toEqual({expectedRevision:1});writes++;associations=[{...associations[0],revision:2,status:'revoked'}];return r.fulfill({json:associations[0]});}
  throw Error('Unexpected '+url.pathname);});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});const section=page.getByRole('region',{name:'Security Confirmation'});await section.getByRole('button',{name:'Load Security Confirmation settings'}).click();await expect(section.getByRole('button',{name:'Enable Security Confirmation'})).toBeDisabled();await section.getByLabel('Caller name').fill('Synthetic Caller');await section.getByLabel('Email address').fill('caller@example.invalid');await section.getByLabel('Company',{exact:true}).fill('Fixture Company');await section.getByRole('button',{name:'Generate random six-digit code'}).click();await expect(section.getByLabel('Six-digit code')).toHaveValue(/^\d{6}$/);await section.getByRole('button',{name:'Reveal prepared code'}).click();await expect(section.getByLabel('Six-digit code')).toHaveAttribute('type','text');await section.getByRole('button',{name:'Hide prepared code'}).click();await section.getByLabel('Six-digit code').fill('061392');await expect(section.getByLabel('Six-digit code')).toHaveAttribute('type','password');await section.getByRole('button',{name:'Save caller association'}).click();await expect(section).toContainText('Synthetic Caller');await expect(section.getByLabel('Six-digit code')).toHaveValue('');await expect(section).not.toContainText('061392');await section.getByRole('button',{name:'Enable Security Confirmation'}).click();await expect(section.getByRole('button',{name:'Disable Security Confirmation'})).toBeVisible();await section.getByLabel('Find a caller by name, company or email').fill('missing company');await expect(section).toContainText('No associations match');await section.getByLabel('Find a caller by name, company or email').fill('Fixture Company');await section.getByRole('button',{name:'Revoke code',exact:true}).click();await expect(section.getByRole('group',{name:'Review exact caller code revocation'})).toContainText('last active code');expect(writes).toBe(2);await section.getByRole('button',{name:'Keep code active'}).click();expect(writes).toBe(2);await section.getByRole('button',{name:'Revoke code',exact:true}).click();await section.getByRole('button',{name:'Confirm code revocation'}).click();await expect(section).toContainText('Enabled - no active caller codes');await expect(section.getByLabel('Association status')).toBeVisible();await section.getByLabel('Association status').selectOption('active');await expect(section).toContainText('No associations match');await section.getByLabel('Association status').selectOption('revoked');await expect(section.getByRole('button',{name:'Replace code'})).toBeVisible();expect(writes).toBe(3);
 // A later published workflow invalidates the previous enabled policy. With no active codes,
 // explicit administrative policy retirement must remain available, not a silent enable/bypass.
 stale=true;enabled=false;flowVersion=8;
 await section.getByRole('button',{name:'Load Security Confirmation settings'}).click();
 await expect(section).toContainText('Incoming reception is blocked');
 await expect(section.getByRole('button',{name:'Enable Security Confirmation'})).toBeDisabled();
 await section.getByRole('button',{name:'Review explicitly disabling caller confirmation'}).click();
 await expect(section.getByRole('group',{name:'Review exact selected number security setting'})).toContainText('Reception revision 8');
 expect(writes).toBe(3);
 await section.getByRole('button',{name:'Cancel selected number security review'}).click();expect(writes).toBe(3);
 await section.getByRole('button',{name:'Review explicitly disabling caller confirmation'}).click();
 await section.getByRole('button',{name:'Confirm selected number security setting'}).click();
 await expect(section).not.toContainText('Incoming reception is blocked');expect(writes).toBe(4);expect(revision).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);await page.setViewportSize({width:1280,height:900});await expect(section).toContainText('Security Confirmation');
});

test('390px exact business line acceptance review separates saved destination, historical caller evidence, and AI failure',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42644',tenant='callcommand-line-evidence-fixture',lineId='11111111-1111-1111-1111-111111111111',profileId='22222222-2222-2222-2222-222222222222',flowId='33333333-3333-3333-3333-333333333333',callId='44444444-4444-4444-4444-444444444444';
 const line={id:lineId,version:1,profileId,activeFlowId:flowId},path='/api/modules/callcommand-ai/product/ticket-routing/lines/'+lineId+'/evidence';
 const shims:Record<string,string>={'@/lib/design-tokens':'export const cardStyle={},semantic={text:"#fff"};'};
 const plugin:Plugin={name:'line-evidence-shim',setup(b){b.onResolve({filter:/.*/},a=>Object.hasOwn(shims,a.path)?{path:a.path,namespace:'fixture'}:undefined);b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:shims[a.path],loader:'js'}));}};
 const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import React from 'react';import {createRoot} from 'react-dom/client';import {IncomingLineEvidence} from './src/components/module-shells/CallCommandRoutingControls';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')).render(<IncomingLineEvidence line={"+JSON.stringify(line)+"} canAdmin disabled={false} hrefFor={p=>p}/>);"},bundle:true,write:false,outfile:'callcommand-line-evidence.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')},plugins:[plugin]});
 let reads=0;
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(req.method()).toBe('GET');expect(req.headers()['x-tenant-id']).toBe(tenant);expect(url.pathname).toBe(path);reads++;
  const latest={callId,createdAt:'2026-12-28T13:00:00Z',status:'failed',realtimeStatus:'failed',realtimeConnectedAt:null,realtimeErrorCode:'CALLCOMMAND_SIP_FAILED',terminalReconciledAt:'2026-12-28T13:00:02Z',providerOutcome:'completed',profileMatch:'matches-id',workflowTrace:'different-revision'};
  const blocked={...latest,status:'blocked',realtimeStatus:'pending',realtimeErrorCode:null,admissionBlock:'CAPACITY_CALLCOMMAND_RECONCILIATION_REQUIRED'};
  const waitingCapacity={checkedAt:'2026-12-28T14:00:00Z',admittedLanes:1,occupiedLanes:1,unresolvedExpired:1,locallyExpirable:0,availableWithoutExpiry:0,availableAfterLocalExpiry:0,overflowPolicy:'refuse'};
  const prior={callId:'55555555-5555-5555-5555-555555555555',createdAt:'2026-12-28T12:00:00Z',status:'completed',realtimeStatus:'completed',realtimeConnectedAt:'2026-12-28T12:00:02Z',providerOutcome:'transferred',profileMatch:'matches-id',workflowTrace:'matches-revision'};
  return route.fulfill({headers:{'Cache-Control':'private, no-store'},json:{lineId,lineVersion:1,profileId,profileReady:true,profileVersion:2,flowId,flowVersion:3,flowReady:true,ticketDestination:'techdeck',ticketRouteRevision:1,ticketDestinationState:'review-required',checkedAt:'2026-12-28T14:00:00Z',
   lastInbound:reads===1?null:reads===3?blocked:latest,recentInbound:reads===1?[]:reads===3?[blocked,prior]:[latest,prior],...(reads===3?{capacity:waitingCapacity}:{})}});
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});expect(reads).toBe(0);
 await page.getByText("Verify this number's route and last inbound call",{exact:true}).click();
 const desk=page.getByRole('region',{name:'Exact phone line acceptance evidence'});await desk.getByRole('button',{name:'Check saved route and inbound history'}).click();
 await expect(desk.getByText(/No real inbound provider call/)).toBeVisible();await expect(desk.getByText('Preferred ticket destination:',{exact:true})).toBeVisible();
 await desk.getByRole('button',{name:'Check saved route and inbound history'}).click();await expect(desk.getByText(/AI connection failed/)).toBeVisible();
 await expect(desk.getByText(/Carrier outcome: Completed/)).toBeVisible();await expect(desk.getByText(/Stored workflow trace references a different revision/)).toBeVisible();
 await expect(desk.getByRole('link',{name:'Open this exact inbound call in history'})).toHaveAttribute('href','/calls/'+callId);
 await expect(desk.getByRole('link',{name:'Open Realtime and call connection health'})).toHaveAttribute('href','/health');
 await desk.getByText('Compare 1 preceding actual inbound call on this number',{exact:true}).click();
 await expect(desk.getByRole('link',{name:'Open preceding call 1'})).toHaveAttribute('href','/calls/55555555-5555-5555-5555-555555555555');
 await expect(desk.getByText(/Current published workflow trace/)).toBeVisible();
 await desk.getByRole('button',{name:'Check saved route and inbound history'}).click();
 const capacity=desk.getByRole('region',{name:'Current local call admission evidence'});
 await expect(capacity).toContainText('An expired call still required terminal reconciliation.');
 await expect(capacity).toContainText('No lease was released by this check.');
 await expect(desk.getByRole('link',{name:'Review current call capacity'})).toHaveAttribute('href','/usage');


 expect(reads).toBe(3);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});


test('390px existing-number setup uses one selected line through defaults, ticket destination and real evidence',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42647',tenant='callcommand-existing-line-fixture';
 const lineA='11111111-1111-4111-8111-111111111111',lineB='22222222-2222-4222-8222-222222222222';
 const pA='33333333-3333-4333-8333-333333333333',pB='44444444-4444-4444-8444-444444444444';
 const fA='55555555-5555-4555-8555-555555555555',fB='66666666-6666-4666-8666-666666666666';
 const lines=[{id:lineA,version:1,name:'North business',phoneMasked:'***1111',profileId:pA,activeFlowId:fA,status:'active'},
  {id:lineB,version:1,name:'South business',phoneMasked:'***2222',profileId:pA,activeFlowId:fA,status:'active'}];
 const profiles=[{id:pA,status:'active',name:'North Reception'},{id:pB,status:'active',name:'South Reception'}];
 const flows=[{id:fA,status:'active',name:'North Workflow',activeVersion:2},{id:fB,status:'active',name:'South Workflow',activeVersion:4}];
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
   import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
   import Existing from './src/components/module-shells/CallCommandExistingLine';
   localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});window.assignmentWrites=[];
   function Host(){const [lines,setLines]=useState(${JSON.stringify(lines)});
   const save=async(line,p,f)=>{window.assignmentWrites.push([line.id,line.version,p,f]);setLines(rows=>rows.map(r=>r.id===line.id?{...r,version:r.version+1,profileId:p,activeFlowId:f}:r));};
   return <Existing lines={lines} profiles={${JSON.stringify(profiles)}} flows={${JSON.stringify(flows)}} numbers={lines} canAdmin disabled={false} runtimeConfigured={true} isSavedReady={()=>false} onSave={save} hrefFor={p=>p}/>;}
   createRoot(document.getElementById('root')).render(<Host/>);
 `},bundle:true,write:false,outfile:'existing-line.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
 const writes:unknown[]=[],reads:string[]=[],behaviorWrites:unknown[]=[],securityWrites:unknown[]=[],policyWrites:unknown[]=[];
 const root='/api/modules/callcommand-ai/product/ticket-routing';
 let config={revision:0,destination:'none',email:null,endpointId:null,endpointVersion:null},securityEnabled=false,securityRevision=0;
 await page.route('**/*',async r=>{const req=r.request(),url=new URL(req.url());if(url.origin!==origin)return r.abort();
   if(url.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
   if(url.pathname==='/app-brand/callcommand-ai-mark.svg')return r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 42 42"><circle cx="21" cy="21" r="20" fill="#0f766e"/></svg>'});
   expect(req.headers()['x-tenant-id']).toBe(tenant);
   const securityPath='/api/modules/callcommand-ai/product/security-confirmation';
   if(url.pathname===securityPath&&req.method()==='GET'){
     reads.push(url.pathname);
     return r.fulfill({json:{name:'Security Confirmation',associations:[{id:'association',revision:1,status:'active',name:'Existing caller',email:'caller@example.invalid',company:'Synthetic business'}],lines:[
       {id:lineA,name:'North business',phoneMasked:'***1111',flowId:fA,flowName:'North Workflow',flowVersion:2,revision:0,enabled:false},
       {id:lineB,name:'South business',phoneMasked:'***2222',flowId:fB,flowName:'South Workflow',flowVersion:4,revision:securityRevision,enabled:securityEnabled}
     ]}});
   }
   if(url.pathname===securityPath+'/lines/'+lineB&&req.method()==='PUT'){securityWrites.push(req.postDataJSON());securityEnabled=true;securityRevision=1;return r.fulfill({json:{id:lineB,revision:securityRevision,enabled:securityEnabled}});}
   if(url.pathname===root+'/flows/'+fB+'/4/prior-destination'){reads.push(url.pathname);return r.fulfill({headers:{'Cache-Control':'private, no-store'},json:{flowId:fB,flowVersion:4,prior:{flowVersion:3,configuration:{...config,destination:'techdeck'}},reason:null}});}
   if(url.pathname===root+'/flows/'+fB+'/4'){
     if(req.method()==='PUT'){writes.push(req.postDataJSON());config={...config,revision:1,destination:'techdeck'};}
     else reads.push(url.pathname);
     return r.fulfill({json:{flowId:fB,flowVersion:4,configuration:config,endpoints:[],lineReview:{reviewDigest:'c'.repeat(64),affectedLines:[{id:lineB,name:'South business',version:2,lifecycleState:'ACTIVE'}]}}});
   }
   if(url.pathname===root+'/lines/'+lineB+'/answering-policy'||url.pathname===root+'/lines/'+lineB+'/business-hours'){
     const policy={lineId:lineB,lineVersion:2,profileId:pB,profileVersion:1,flowId:fB,flowVersion:4,timezone:'UTC',liveBehavior:'ai_receptionist',afterHoursBehavior:'voicemail',fallbackBehavior:'callback',digest:'d'.repeat(64),schedule:{always:true,timezone:'UTC',weekly:{mon:[],tue:[],wed:[],thu:[],fri:[],sat:[],sun:[]}},alwaysOpen:true,businessHoursOpen:true,recordingEnabled:false,recordingConsentRequired:true,verifiedTargets:[{id:'help',label:'Verified support team',verifiedAt:'2026-12-29T14:00:00Z',updatedAt:'2026-12-29T14:00:00Z'}]};
     if(req.method()==='PATCH'){const body=req.postDataJSON();policyWrites.push(body);if(body.schedule)return r.fulfill({headers:{'Cache-Control':'private, no-store'},json:{...policy,lineVersion:4,liveBehavior:'ai_screen_then_transfer',afterHoursBehavior:'ai_intake',schedule:body.schedule,alwaysOpen:false,digest:'f'.repeat(64)}});return r.fulfill({headers:{'Cache-Control':'private, no-store'},json:{...policy,lineVersion:3,liveBehavior:body.liveBehavior,afterHoursBehavior:body.afterHoursBehavior,digest:'e'.repeat(64)}});}
     return r.fulfill({headers:{'Cache-Control':'private, no-store'},json:policy});
   }
   if(url.pathname===root+'/lines/'+lineB+'/receptionist'){
     const behavior={lineId:lineB,lineVersion:2,profileId:pB,profileVersion:1,profileName:'South Reception',businessContext:{businessName:'South Company',department:'Support',purpose:'Help callers',description:'Public services'},greeting:'Welcome to South',voiceId:'alloy',fallbackBehavior:'voicemail',afterHoursInstructions:'',voicemailGreeting:'',affectedLines:[{id:lineB,version:2,name:'South business'}],digest:'b'.repeat(64)};
     if(req.method()==='PATCH'){const change=req.postDataJSON();behaviorWrites.push(change);return r.fulfill({headers:{'Cache-Control':'private, no-store'},json:{...behavior,...change,profileVersion:2,digest:'c'.repeat(64)}});}
     reads.push(url.pathname);return r.fulfill({headers:{'Cache-Control':'private, no-store'},json:behavior});
   }
   if(url.pathname===root+'/lines/'+lineB+'/evidence'){reads.push(url.pathname);return r.fulfill({headers:{'Cache-Control':'private, no-store'},json:{
     lineId:lineB,lineVersion:2,profileId:pB,profileReady:true,profileVersion:1,flowId:fB,flowReady:true,flowVersion:4,
     checkedAt:'2026-12-29T14:00:00Z',ticketDestination:'techdeck',ticketRouteRevision:1,ticketDestinationState:'review-required',lastInbound:null}});}
   throw Error('Unexpected request '+url.pathname);
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 const desk=page.getByRole('region',{name:'Configure an existing business number'});
 await expect(desk).toContainText('Select a number before editing');
 const select=desk.getByLabel('Existing business number');await select.selectOption(lineB);
 await expect(desk).toContainText('The receptionist is shared with 1 other saved business number.');
 await expect(desk).toContainText('The ticket preference is shared with 1 other saved business number using the same workflow.');
 await expect(desk.getByRole('button',{name:"Review this number's answering policy"})).toBeEnabled();
 expect(reads).toHaveLength(0);
 await desk.getByRole('button',{name:'1. Set the answering defaults'}).click();
 await desk.getByLabel('Receptionist for this number').selectOption(pB);await desk.getByLabel('Workflow for this number').selectOption(fB);
 await desk.getByRole('button',{name:'Save selected phone line assignment'}).click();
 await expect(desk).toContainText('South Workflow - revision 4');
 await expect(desk).not.toContainText('The ticket preference is shared with');
 await desk.getByRole('button',{name:'Review current receptionist behavior'}).click();
 const behavior=desk.getByRole('region',{name:'Current receptionist behavior'});await behavior.getByRole('button',{name:'Load current receptionist behavior'}).click();
 await expect(behavior.getByRole('list',{name:'Affected saved business lines'})).toContainText('South business');await behavior.getByLabel('Greeting callers hear').fill('New synthetic greeting');await behavior.getByLabel('Business name',{exact:true}).fill('South Services');await behavior.getByLabel('What should the receptionist help callers with?').fill('Record service requests');
 await expect(behavior.getByRole('button',{name:'Save current receptionist behavior'})).toBeDisabled();await behavior.getByRole('checkbox').check();await behavior.getByRole('button',{name:'Save current receptionist behavior'}).click();await expect(behavior.getByRole('status')).toContainText('Saved receptionist behavior');expect(behaviorWrites).toHaveLength(1);expect(behaviorWrites[0]).toMatchObject({businessContext:{businessName:'South Services',purpose:'Record service requests'}});
 await desk.getByRole('button',{name:'Optional: configure caller identity codes'}).click();
 const security=desk.getByRole('region',{name:'Security Confirmation'});
 await security.getByRole('button',{name:'Load Security Confirmation settings'}).click();
 await expect(security).toContainText('Codes are organization-wide');
 await expect(security).toContainText('South business');
 await expect(security).not.toContainText('North business');
 await security.getByRole('button',{name:'Review enabling Security Confirmation'}).click();
 expect(securityWrites).toHaveLength(0);
 await expect(security.getByRole('group',{name:'Review exact selected number security setting'})).toContainText('South Workflow revision 4');
 await security.getByRole('button',{name:'Confirm selected number security setting'}).click();
 await expect(security.getByRole('button',{name:'Review disabling Security Confirmation'})).toBeVisible();
 expect(securityWrites).toEqual([{enabled:true,expectedRevision:0,flowId:fB,flowVersion:4}]);
 await desk.getByRole('button',{name:'Review the ticket destination for these callers'}).click();
 await desk.getByRole('button',{name:'Review previous workflow ticket destination'}).click();
 await expect(desk.getByRole('group',{name:'Review previous workflow destination'})).toContainText('Revision 3: TechDeck support ticket');
 await desk.getByRole('button',{name:'Use previous destination in this draft'}).click();
 expect(writes).toHaveLength(0);
 await expect(desk.getByLabel('Where should reviewed ticket requests go?')).toHaveValue('techdeck');
 const continueButton=desk.getByRole('button',{name:'Continue with this saved destination to actual call readiness'});
 await expect(continueButton).toHaveCount(0);
 await desk.getByRole('button',{name:'Save preferred ticket destination'}).click();
 await expect(desk).toContainText('Current saved destination: TechDeck support ticket');
 await continueButton.click();
 await desk.getByText("Verify this number's route and last inbound call",{exact:true}).click();
 await desk.getByRole('button',{name:'Check saved route and inbound history'}).click();
 await expect(desk).toContainText('No real inbound provider call has been recorded');
 expect(reads).toEqual([root+'/lines/'+lineB+'/receptionist','/api/modules/callcommand-ai/product/security-confirmation','/api/modules/callcommand-ai/product/security-confirmation',root+'/flows/'+fB+'/4',root+'/flows/'+fB+'/4/prior-destination',root+'/lines/'+lineB+'/evidence']);
 expect(writes).toEqual([{expectedRevision:0,destination:'techdeck',email:null,endpointId:null,endpointVersion:null,selectedLineId:lineB,lineReviewDigest:'c'.repeat(64)}]);
 expect(await page.evaluate(()=>(window as any).assignmentWrites)).toEqual([[lineB,1,pB,fB]]);
 await desk.getByRole('button',{name:'Set how this number answers and transfers'}).click();
 const policy=desk.getByRole('region',{name:'Selected number answering policy'});
 await policy.getByRole('button',{name:'Load exact answering policy'}).click();
 await expect(policy).toContainText('Verified support team');
 await policy.getByLabel('During business hours').selectOption('ai_screen_then_transfer');
 await policy.getByLabel('Outside business hours').selectOption('ai_intake');
 await expect(policy.getByRole('button',{name:'Save reviewed answering policy'})).toBeDisabled();
 await policy.getByRole('checkbox').check();await policy.getByRole('button',{name:'Save reviewed answering policy'}).click();
 await expect(policy.getByRole('status')).toContainText('Saved exact answering policy');
 expect(policyWrites).toEqual([{digest:'d'.repeat(64),liveBehavior:'ai_screen_then_transfer',afterHoursBehavior:'ai_intake',confirmed:true}]);
 await policy.getByRole('button',{name:'Edit weekly business hours'}).click();
 await policy.getByLabel('Schedule timezone (IANA name)').fill('America/New_York');
 await policy.getByLabel('Open 24 hours every day (clears weekly intervals)').uncheck();
 await policy.getByRole('button',{name:'Add Monday shift'}).click();
 await expect(policy.getByRole('button',{name:'Save reviewed weekly business hours'})).toBeDisabled();
 await policy.getByLabel('I reviewed all days and the timezone for this selected number.',{exact:false}).check();
 await policy.getByRole('button',{name:'Save reviewed weekly business hours'}).click();
 await expect(policy.getByRole('status')).toContainText('Saved exact weekly business hours');
 expect(policyWrites[1]).toEqual({digest:'e'.repeat(64),confirmed:true,schedule:{always:false,timezone:'America/New_York',weekly:{mon:[{open:'09:00',close:'17:00'}],tue:[],wed:[],thu:[],fri:[],sat:[],sun:[]}}});

 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
 // Line-first navigation selects the exact current number and existing editor,
 // without an implicit mutation or unrelated provider/read request.
 const readsBeforeLink=reads.length,writesBeforeLink=writes.length;
 await page.goto(origin+'?line='+lineB+'&stage=assignment');await page.addScriptTag({content:bundle.outputFiles[0].text});
 await expect(desk.getByLabel('Existing business number')).toHaveValue(lineB);
 await expect(desk.getByRole('button',{name:'1. Set the answering defaults'})).toHaveAttribute('aria-pressed','true');
 await expect(desk.getByLabel('Receptionist for this number')).toHaveValue(pA);
 expect(reads.length).toBe(readsBeforeLink);expect(writes.length).toBe(writesBeforeLink);
 expect(await page.evaluate(()=>(window as any).assignmentWrites)).toEqual([]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
 // Direct saved workflow shortcut drafts only the exact selected assignment.
 await page.goto(origin+'?stage=assignment&assignment=flow&configuration='+fB);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await expect(desk.getByText('Assign requested workflow: South Workflow')).toBeVisible();
 await expect(desk.getByLabel('Existing business number')).toHaveValue('');
 await desk.getByLabel('Existing business number').selectOption(lineB);
 await expect(desk.getByLabel('Workflow for this number')).toHaveValue(fB);
 await expect(desk.getByLabel('Receptionist for this number')).toHaveValue(pA);
 expect(await page.evaluate(()=>(window as any).assignmentWrites)).toEqual([]);
 await desk.getByRole('button',{name:'Save selected phone line assignment'}).click();
 expect(await page.evaluate(()=>(window as any).assignmentWrites)).toEqual([[lineB,1,pA,fB]]);
 await page.goto(origin+'?line='+lineB+'&stage=assignment&assignment=flow&configuration=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');await page.addScriptTag({content:bundle.outputFiles[0].text});
 await expect(desk.getByText('Requested saved configuration is no longer available.')).toBeVisible();
 await expect(desk.getByRole('button',{name:'Save selected phone line assignment'})).toHaveCount(0);
 expect(await page.evaluate(()=>(window as any).assignmentWrites)).toEqual([]);
});


test('390px real inbound failure creates one internal investigation and recovers its original result',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42648',tenant='callcommand-failure-followup',callId='11111111-1111-4111-8111-111111111111';
 const taskId='22222222-2222-4222-8222-222222222222',path='/api/modules/callcommand-ai/product/failure-followup/'+callId,sourceVersion='2026-12-29T14:00:00.000Z';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
  import React from 'react';import {createRoot} from 'react-dom/client';
  import Failure from './src/components/module-shells/CallCommandFailureFollowup';
  localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
  createRoot(document.getElementById('root')).render(<Failure callId={${JSON.stringify(callId)}} disabled={false} hrefFor={p=>p}/>);
 `},bundle:true,write:false,outfile:'callcommand-failure-followup.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
 const writes:unknown[]=[];let recorded=false,taskStatus='open',observedOutcome:null|string=null,taskVersion=sourceVersion;
 await page.route('**/*',async r=>{
  const url=new URL(r.request().url());if(url.origin!==origin)return r.abort();
  if(url.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
  expect([path,path+'/progress']).toContain(url.pathname);expect(r.request().headers()['x-tenant-id']).toBe(tenant);
  if(r.request().method()==='POST'){
    const cmd=r.request().postDataJSON();writes.push(cmd);
    if(url.pathname===path){recorded=true;return r.abort();}
    if(cmd.action==='start'){taskStatus='in_progress';taskVersion='2026-12-29T14:01:00.000Z';}
    else{taskStatus='completed';taskVersion='2026-12-29T14:02:00.000Z';observedOutcome=cmd.outcome;return r.abort();}
  }
  return r.fulfill({headers:{'Cache-Control':'private, no-store'},json:{callId,sourceVersion,failureKind:'ai-failure',
    task:recorded?{id:taskId,status:taskStatus,assignedToMe:true,title:'Review unsuccessful inbound call',updatedAt:taskVersion,outcome:observedOutcome}:null}});
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Record internal troubleshooting follow-up',{exact:true}).click();
 const panel=page.getByRole('region',{name:'Recorded call troubleshooting follow-up'});
 await panel.getByRole('button',{name:'Check recorded failure and original task'}).click();
 await expect(panel).toContainText('Recorded AI connection failure');
 await expect(panel.getByRole('button',{name:'Create internal investigation task'})).toBeDisabled();
 await panel.getByRole('checkbox').check();
 await panel.getByRole('button',{name:'Create internal investigation task'}).click();
 await expect(panel.getByRole('status')).toContainText('result is unconfirmed');
 await panel.getByRole('button',{name:'Check recorded failure and original task'}).click();
 await expect(panel).toContainText('Task status: open - Assigned to you');
 await expect(panel.getByRole('link',{name:'Open CallCommand follow-up tasks'})).toHaveAttribute('href','/actions');
 await expect(panel.getByRole('button',{name:'Create internal investigation task'})).toHaveCount(0);
 await panel.getByRole('button',{name:'Start internal investigation'}).click();
 await expect(panel).toContainText('Task status: in progress');
 const review=panel.getByRole('region',{name:'Record investigation outcome'});
 await review.getByLabel('Observed review outcome').selectOption('provider-review-needed');
 await expect(review.getByRole('button',{name:'Record investigation outcome'})).toBeDisabled();
 await review.getByRole('checkbox').check();
 await review.getByRole('button',{name:'Record investigation outcome'}).click();
 await expect(panel.getByRole('status')).toContainText('result is unconfirmed');
 await panel.getByRole('button',{name:'Check recorded failure and original task'}).click();
 await expect(panel).toContainText('Recorded review outcome: Provider review still needed');
 await expect(panel.getByRole('button',{name:'Start internal investigation'})).toHaveCount(0);
 expect(writes).toEqual([{sourceVersion,failureKind:'ai-failure',confirmed:true},
   {action:'start',taskId,expectedUpdatedAt:sourceVersion,confirmed:true},
   {action:'complete',taskId,expectedUpdatedAt:'2026-12-29T14:01:00.000Z',confirmed:true,outcome:'provider-review-needed'}]);
});

 test('390px cleanup archives exact unused configurations and leaves assigned defaults protected',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42649',tenant='callcommand-cleanup-fixture',path='/api/modules/callcommand-ai/product/route-cleanup';
 const profile='11111111-1111-4111-8111-111111111111',flow='22222222-2222-4222-8222-222222222222',bound='33333333-3333-4333-8333-333333333333';
 const row={status:'active',version:1,activeVersion:null,legacyFallbackDefault:false,available:true,blocker:null,digest:'a'.repeat(64)};
 const configurations=[{...row,id:profile,kind:'profile',name:'Unused receptionist'},{...row,id:flow,kind:'flow',name:'Unused workflow',activeVersion:1},{...row,id:bound,kind:'profile',name:'Current assigned receptionist',available:false,blocker:'CALLCOMMAND_ROUTE_ASSIGNED'}];let writes=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import {UnusedRouteCleanup} from './src/components/module-shells/CallCommandRoutingControls';localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});createRoot(document.getElementById('root')!).render(<UnusedRouteCleanup canAdmin disabled={false} onRefresh={async()=>{}}/>);`},bundle:true,write:false,outfile:'route-cleanup.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
 await page.route('**/*',async r=>{const url=new URL(r.request().url());if(url.origin!==origin)return r.abort();if(url.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});if(url.pathname!==path)return r.abort();
 const headers={'Cache-Control':'private, no-store'};if(r.request().method()==='GET')return r.fulfill({headers,json:{configurations}});writes++;const body=r.request().postDataJSON();expect(body).toEqual({confirmed:true,selection:[{id:profile,kind:'profile',digest:row.digest},{id:flow,kind:'flow',digest:row.digest}]});return r.fulfill({headers,json:{archived:[{id:profile,kind:'profile',archived:true},{id:flow,kind:'flow',archived:true}]}});});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByText('Clean up unused receptionists and workflows',{exact:true}).click();const desk=page.getByRole('region',{name:'Unused configuration cleanup'});await desk.getByRole('button',{name:'Review saved configurations for cleanup'}).click();await expect(desk.getByLabel(/Current assigned receptionist/)).toBeDisabled();await desk.getByLabel(/Unused receptionist/).check();await desk.getByLabel(/Unused workflow/).check();await expect(desk.getByRole('button',{name:'Archive selected unused configurations'})).toBeDisabled();await desk.getByLabel(/Archive only the 2 selected/).check();await desk.getByRole('button',{name:'Archive selected unused configurations'}).click();await expect(desk.getByRole('status')).toContainText('Archived 2 unused configurations');await expect(desk.getByText('Archived history (2)')).toBeVisible();expect(writes).toBe(1);
 });


test('direct business number history opens scoped real records, not another line or a broad history request',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42644',tenant='callcommand-history-link-fixture',line='11111111-1111-1111-1111-111111111111',other='22222222-2222-2222-2222-222222222222',call='33333333-3333-3333-3333-333333333333',root='/api/modules/callcommand-ai/product/call-history';
 const shims:Record<string,string>={'@/components/AuthProvider':'const user={id:"fixture"};const captureIdentity=()=>()=>true;export function useAuth(){return {user,captureIdentity};}','@/lib/design-tokens':'export const semantic={},buttonStyles={secondary:{}};'};
 const plugin:Plugin={name:'history-link-shim',setup(b){b.onResolve({filter:/.*/},a=>Object.hasOwn(shims,a.path)?{path:a.path,namespace:'fixture'}:undefined);b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:shims[a.path],loader:'js'}));}};
 const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import History from './src/components/module-shells/CallCommandHistorySearch';localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});createRoot(document.getElementById('root')!).render(<History numbers={${JSON.stringify([{id:line,name:'Support'},{id:other,name:'Sales'}])}} onChoose={()=>{}}/>);`},bundle:true,write:false,outfile:'line-history-link.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')},plugins:[plugin]});
 let reads=0;const requested:string[]=[];
 await page.route('**/*',async r=>{const req=r.request(),url=new URL(req.url());if(url.origin!==origin)return r.abort();if(url.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
  expect(req.method()).toBe('GET');expect(req.headers()['x-tenant-id']).toBe(tenant);expect(url.pathname).toBe(root);reads++;requested.push(url.searchParams.get('line')??'');
  return r.fulfill({headers:{'Cache-Control':'private, no-store'},json:{calls:[{id:call,channelId:reads===1?line:other,createdAt:'2026-12-28T11:00:00.000Z',direction:'inbound',subjectName:reads===1?'Original Support call':'Unexpected Sales call',status:'completed'}],nextCursor:null}});
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin+'/?line='+line);await page.addScriptTag({content:code.outputFiles[0].text});
 const section=page.getByRole('region',{name:'Full recorded call history'});await expect(section.getByLabel('Business line')).toHaveValue(line);await expect(section).toContainText('Original Support call');expect(requested).toEqual([line]);
 await section.getByRole('button',{name:'Search recorded calls'}).click();await expect(section.getByRole('status')).toContainText('Could not verify recorded history');await expect(section).not.toContainText('Unexpected Sales call');expect(requested).toEqual([line,line]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
