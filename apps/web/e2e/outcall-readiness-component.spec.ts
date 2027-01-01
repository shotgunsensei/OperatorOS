import { expect, test, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { build } from 'esbuild';

// Mount the actual component with an explicitly synthetic API boundary. This
// proves UI behavior only; exact-host SSO and live delivery remain separate.
const root = resolve(import.meta.dirname, '..');
const require = createRequire(resolve(root, 'package.json'));
let bundle: string;
let stylesheet: string;
test.beforeAll(async () => {
  const palette = readFileSync(resolve(root, 'src/components/SaasLayout.tsx'), 'utf8').match(/const colors = \{[\s\S]*?\n\};/)?.[0];
  if (!palette) throw new Error('The canonical palette could not be read');
  const result = await build({
    stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import Workspace from './src/components/module-shells/OutCallWorkspace'; createRoot(document.getElementById('root')).render(React.createElement(Workspace,{view:window.fixtureView,recordId:window.fixtureRecord,canWrite:true}));`, resolveDir: root, loader: 'tsx' },
    bundle: true, write: false, outdir: 'synthetic-outcall-component', platform: 'browser', format: 'iife', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"test"' },
    alias: { '@': resolve(root, 'src'), 'react': dirname(require.resolve('react')), 'react-dom': dirname(require.resolve('react-dom')) },
    plugins: [{ name: 'synthetic-outcall-boundaries', setup(plugin) {
      // Use the real palette without mounting unrelated platform chrome.
      plugin.onResolve({ filter: /components[\\/]SaasLayout(?:\.tsx)?$/ }, () => ({ path: 'palette', namespace: 'palette' }));
      plugin.onLoad({ filter: /.*/, namespace: 'palette' }, () => ({ contents: `export ${palette}`, loader: 'js' }));
      plugin.onResolve({ filter: /(?:[\\/]lib[\\/]auth(?:\.ts)?$|^@\/lib\/auth$|^next\/(?:navigation|link)$)/ }, args => ({ path: args.path, namespace: 'synthetic' }));
      plugin.onLoad({ filter: /.*/, namespace: 'synthetic' }, args => ({ contents: args.path === 'next/navigation'
        ? 'export const useRouter=()=>({push:path=>window.navigation.push(path)});'
        : args.path === 'next/link' ? 'import React from "react"; export default function Link(props){return React.createElement("a",props);}'
          : 'export const moduleShellApi={outcall:window.outcallApi}; export const getActiveTenantId=()=>window.fixtureTenant;', loader: 'js' }));
    } }],
  });
  bundle = result.outputFiles.find(file => file.path.endsWith('.js'))!.text;
  stylesheet = result.outputFiles.find(file => file.path.endsWith('.css'))!.text;
});

async function mount(page: Page, view: string, configured = true, ready = true, initialFailure = false, overrides: { accepted?: boolean; verified?: boolean; profile?: boolean; multipleProfiles?:boolean; recordId?:string } = {}) {
  // Loopback is a secure context for the real Web Crypto request identity.
  // Fulfill locally so no server, external hostname or account is contacted.
  await page.unroute('http://localhost:55499/**');
  await page.route('http://localhost:55499/**', route => route.fulfill({ contentType: 'text/html', body: '<html><body style="margin:0;background:#10101b"><div id="root"></div></body></html>' }));
  await page.goto('http://localhost:55499/');
  await page.evaluate(({ view, configured, ready, initialFailure, overrides }) => {
    const fixture = window as any;
    fixture.fixtureView = view; fixture.fixtureRecord=overrides.recordId; fixture.fixtureTenant='fixture-outcall-tenant'; fixture.navigation = []; fixture.scheduleKeys = []; fixture.scheduleRunTimes = []; fixture.reads = 0;fixture.statusReads=[];fixture.originalReceipt=null;fixture.statusMissing=false;
    fixture.failSchedule = false; fixture.failLoad = initialFailure; fixture.scheduleProfiles=[];fixture.scheduleReviews=[];fixture.verificationRequests=[];fixture.badReceipt=false; fixture.badScheduleReceipt=false;
    fixture.cancelWrites = []; fixture.callReads = []; fixture.cancelResponseLost = false; fixture.recordMismatch = false;
    fixture.workspace = {
      settings: { tenantId:'fixture-outcall-tenant',userId:'fixture-outcall-user',disclaimerAcceptedAt: overrides.accepted === false ? null : new Date().toISOString(), phoneVerifiedAt: (overrides.verified ?? view !== 'verification') ? new Date().toISOString() : null, phoneMasked: '+1••••4321' },
      profiles: overrides.profile === false ? [] : [{ id: 'profile-1', name: 'Neutral callback', language: 'en-US' },...(overrides.multipleProfiles?[{id:'profile-2',name:'Second callback',language:'en-US'}]:[])], triggers: [], usage: [],
      calls: Array.from({ length: 6 }, (_, i) => ({ id: `call-${i}`, destinationMasked: '+1••••4321', status: 'scheduled', scheduledAt: new Date().toISOString() })),
      callsHasMore: true, provider: { name: configured ? 'twilio' : 'disabled', configured, ready, reason: null }, safety: {},
    };
    fixture.outcallApi = {
      workspace: async () => { fixture.reads++; if (fixture.failLoad) throw new Error('Temporary workspace failure'); return structuredClone(fixture.workspace); },
      schedule: async (payload: any) => { fixture.scheduleKeys.push(payload.idempotencyKey);fixture.scheduleRunTimes.push(payload.runAt??null);fixture.scheduleProfiles.push(payload.profileId);fixture.scheduleReviews.push({masked:payload.expectedPhoneMasked,verifiedAt:payload.expectedPhoneVerifiedAt}); if(fixture.failSchedule!=='validation')fixture.originalReceipt={call:{id:'scheduled-once',tenantId:fixture.workspace.settings.tenantId,userId:fixture.workspace.settings.userId,profileId:payload.profileId,idempotencyKey:payload.idempotencyKey,source:'web',destinationMasked:payload.expectedPhoneMasked,scheduledAt:payload.runAt??new Date().toISOString(),status:'scheduled'},replayed:true}; if (fixture.failSchedule && fixture.scheduleKeys.length === 1) throw fixture.failSchedule === 'validation' ? { status: 400, error: 'Choose a future time' } : new Error('Response lost'); return {call:{id:'scheduled-once',tenantId:fixture.workspace.settings.tenantId,userId:fixture.workspace.settings.userId,
        profileId:payload.profileId,idempotencyKey:fixture.badScheduleReceipt?'wrong-key':payload.idempotencyKey,source:'web',
        destinationMasked:fixture.workspace.settings.phoneMasked,scheduledAt:payload.runAt??new Date().toISOString(),status:'scheduled'},
        replayed:fixture.scheduleKeys.length>1}; },
      createProfile:async(input:any)=>{
        fixture.createProfileWrites??=[];fixture.createProfileWrites.push(input);
        const profile={id:'new-profile-exact',tenantId:fixture.fixtureTenant,userId:fixture.workspace.settings.userId,...input,voice:'alice',language:'en-US',version:1,active:true};
        fixture.workspace.profiles.push(profile);
        if(fixture.createProfileLost)throw Error('Synthetic create response lost');
        return {profile};
      },
      profileEditReview:async(id:string)=>{
        fixture.profileReviewReads??=[];fixture.profileReviewReads.push(id);
        const p=fixture.workspace.profiles.find((x:any)=>x.id===id);
        const saved={message:'Original private message.',voice:'alice',version:1,active:true,...p};
        return {tenantId:fixture.fixtureTenant,userId:fixture.workspace.settings.userId,profile:saved,providerContacted:false,linkedActiveTriggers:1,
          outstanding:fixture.profilePending?[{id:'call-1',status:'scheduled',scheduledAt:fixture.workspace.calls[1].scheduledAt}]:[],hasMore:false,canEdit:!fixture.profilePending};
      },
      updateProfile:async(id:string,input:any)=>{
        fixture.profileWrites??=[];fixture.profileWrites.push({id,...input});
        const p=fixture.workspace.profiles.find((x:any)=>x.id===id);Object.assign(p,input,{version:input.expectedVersion+1,active:true});
        throw Error('Synthetic saved response lost');
      },
      requestStatus:async(key:string)=>{fixture.statusReads.push(key);if(fixture.statusMissing||fixture.originalReceipt?.call.idempotencyKey!==key)throw {status:404,error:'Not found'};return structuredClone(fixture.originalReceipt);},
      startPhoneVerification: async(phone:string)=>{
        fixture.verificationRequests.push({phone,stage:'start'});
        return {started:true,phoneMasked:fixture.badReceipt?'+15••••9999':phone.slice(0,3)+'••••'+phone.slice(-4)};
      },
      confirmPhoneVerification: async(phone:string,code:string)=>{
        fixture.verificationRequests.push({phone,code,stage:'confirm'});
        if(!fixture.badReceipt){fixture.workspace.settings.phoneVerifiedAt=new Date().toISOString();fixture.workspace.settings.phoneMasked=phone.slice(0,3)+'••••'+phone.slice(-4);}
        return {verified:!fixture.badReceipt,phoneMasked:phone.slice(0,3)+'••••'+phone.slice(-4)};
      },
      cancel: async (id: string) => {
        fixture.canceled = id; fixture.cancelWrites.push(id);
        if (fixture.cancelConflict) throw { status: 409, error: 'Only a pending call can be canceled' };
        const prior = fixture.workspace.calls.find((row: any) => row.id === id) ?? fixture.olderCall;
        const call = { ...prior, status: 'canceled', canceledAt: new Date().toISOString() };
        fixture.workspace.calls = fixture.workspace.calls.map((row: any) => row.id === id ? call : row);
        if (fixture.olderCall?.id === id) fixture.olderCall = call;
        if (fixture.cancelResponseLost) throw new Error('Response lost');
        return { call };
      },
      workQueue: async()=>{
        fixture.queueReads=(fixture.queueReads??0)+1;
        return {tenantId:fixture.fixtureTenant,userId:fixture.wrongQueueOwner?'foreign-user':fixture.workspace.settings.userId,
          checkedAt:new Date().toISOString(),hasMore:false,providerContacted:false,rows:[{id:'old-unconfirmed-request',status:'processing',category:'unconfirmed',
          scheduledAt:'2026-12-01T00:00:00.000Z',updatedAt:'2026-12-01T00:00:01.000Z',startedAt:null,currentProfileName:'Current reminder'}]};
      },
      callOutcome: async(id:string)=>{
        fixture.outcomeReads??=[];fixture.outcomeReads.push(id);
        const c=fixture.workspace.calls.find((r:any)=>r.id===id);
        return {tenantId:fixture.fixtureTenant,userId:fixture.wrongOutcomeOwner?'foreign-user':fixture.workspace.settings.userId,
          call:{id:c.id,status:'processing',category:'unconfirmed',scheduledAt:c.scheduledAt,startedAt:c.scheduledAt,completedAt:null,canceledAt:null,updatedAt:c.scheduledAt},checkedAt:new Date().toISOString(),providerContacted:false};
      },
      cancellationReview:async(id:string)=>{
        fixture.cancelReviewReads??=[];fixture.cancelReviewReads.push(id);const c=fixture.workspace.calls.find((r:any)=>r.id===id);
        return {tenantId:fixture.fixtureTenant,userId:fixture.workspace.settings.userId,providerContacted:false,reviewToken:'a'.repeat(64),
          canCancel:c.status==='scheduled',call:{...c,profileId:'profile-1',updatedAt:c.scheduledAt,canceledAt:c.canceledAt??null}};
      },
      cancelReviewed:async(id:string,token:string)=>{
        fixture.reviewedCancelWrites??=[];fixture.reviewedCancelWrites.push({id,token});const c=fixture.workspace.calls.find((r:any)=>r.id===id);
        c.status='canceled';c.canceledAt=new Date().toISOString();
        throw Error('Synthetic response lost');
      },
      callRecord: async (id: string) => {
        fixture.callReads.push(id);
        const call = fixture.workspace.calls.find((row: any) => row.id === id) ?? fixture.olderCall;
        return { call: fixture.recordMismatch ? { ...call, id: 'not-requested' } : call };
      },
      callsPage: async () => {
        fixture.olderCall ??= { id: 'older-call', destinationMasked: '+1••••9876', status: 'scheduled', scheduledAt: new Date().toISOString() };
        return { calls: [fixture.olderCall], hasMore: false };
      },
    };
  }, { view, configured, ready, initialFailure, overrides });
  await page.addStyleTag({ content: stylesheet });
  await page.addScriptTag({ content: bundle });
}

for (const width of [1280, 390]) {
  test(`all pending rows and older cancellation remain reachable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await mount(page, 'schedules');
    await expect(page.getByRole('button', { name: 'Cancel call', exact: true })).toHaveCount(6);
    await page.getByRole('button', { name: 'Load older calls' }).click();
    await expect(page.getByRole('button', { name: 'Cancel call', exact: true })).toHaveCount(7);
    await page.getByRole('button', { name: 'Cancel call', exact: true }).last().click();
    await expect(page.getByText('Scheduled call canceled.')).toBeVisible();
    expect(await page.evaluate(() => (window as any).canceled)).toBe('older-call');
    await expect(page.getByRole('button', { name: 'Cancel call', exact: true })).toHaveCount(6);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });
}

test('lost schedule responses retry the same request and asynchronous outcomes refresh', async ({ page }) => {
  await page.clock.install();
  await mount(page, 'schedules');
  await page.evaluate(() => { (window as any).failSchedule = true; });
  await page.getByTestId('button-outcall-schedule').click();
  await expect(page.getByRole('button', { name: 'Retry same call request' })).toBeVisible();
  await page.getByRole('button', { name: 'Retry same call request' }).click();
  await expect(page.getByText('Durable call request scheduled.')).toBeVisible();
  const keys = await page.evaluate(() => (window as any).scheduleKeys);
  expect(keys).toHaveLength(2); expect(keys[0]).toBe(keys[1]);
  await page.evaluate(() => { (window as any).workspace.calls[0].status = 'completed'; });
  await page.clock.runFor(16_000);
  await expect(page.getByRole('button', { name: 'Cancel call', exact: true })).toHaveCount(5);
});

test('provider activation and load recovery are presented honestly', async ({ page }) => {
  await mount(page, 'verification', true, false);
  await expect(page.getByText('Calling awaits activation')).toBeVisible();
  await expect(page.getByTestId('button-outcall-start-verification')).toBeDisabled();
  await mount(page, 'verification', true, true, true);
  await expect(page.getByText('Temporary workspace failure')).toBeVisible();
  await page.evaluate(() => { (window as any).failLoad = false; });
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Calling setup authorized; provider connection not checked')).toBeVisible();
  await expect(page.getByText('Calling service connected')).toHaveCount(0);
});

test('an initial validation rejection allows correction without replacing an uncertain intent', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-24T07:30:10Z'));
  await mount(page, 'schedules');
  await page.evaluate(() => { (window as any).failSchedule = 'validation'; });
  await page.getByTestId('button-outcall-schedule').click();
  await expect(page.getByText('Choose a future time')).toBeVisible();
  const dateTime = page.getByLabel('Or choose a date and time');
  await expect(dateTime).toBeEnabled();
  await page.getByRole('group', { name: 'When to call' }).getByRole('button', { name: 'In 15 min' }).click();
  await expect(dateTime).not.toHaveValue('');
  expect(await page.evaluate(() => (window as any).scheduleKeys)).toHaveLength(1);
  await page.getByTestId('button-outcall-schedule').click();
  await expect(page.getByText('Durable call request scheduled.')).toBeVisible();
  const { keys, times } = await page.evaluate(() => ({ keys: (window as any).scheduleKeys, times: (window as any).scheduleRunTimes }));
  expect(keys).toHaveLength(2); expect(keys[0]).not.toBe(keys[1]);
  expect(times).toEqual([null, '2026-12-24T07:46:00.000Z']);
});


test('a lost cancellation is checked from its own call record without canceling again', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mount(page, 'schedules');
  await page.getByRole('button', { name: 'Load older calls' }).click();
  await page.evaluate(() => { (window as any).cancelResponseLost = true; (window as any).recordMismatch = true; });
  const row = page.getByRole('listitem').filter({ hasText: '9876' });
  await row.getByRole('button', { name: 'Cancel call', exact: true }).click();
  await expect(page.getByText('Cancellation not confirmed. Check the call before taking another action.')).toBeVisible();
  await expect(row.getByRole('button', { name: 'Cancel call', exact: true })).toHaveCount(0);
  const check = row.getByRole('button', { name: 'Check cancellation' });
  await check.click();
  await expect(page.getByText('The exact call status could not be verified.')).toBeVisible();
  await expect(page.getByText('Scheduled call canceled.')).toHaveCount(0);
  await page.evaluate(() => { (window as any).recordMismatch = false; });
  await check.click();
  await expect(page.getByText('Scheduled call canceled.')).toBeVisible();
  await expect(row).toContainText('canceled');
  const trace = await page.evaluate(() => ({ writes: (window as any).cancelWrites, reads: (window as any).callReads }));
  expect(trace).toEqual({ writes: ['older-call'], reads: ['older-call', 'older-call'] });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});


test('a call that already started is not shown as canceled after a conflict', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mount(page, 'schedules');
  await expect(page.getByRole('button', { name: 'Cancel call', exact: true })).toHaveCount(6);
  await page.evaluate(() => {
    const fixture = window as any;
    fixture.cancelConflict = true;
    fixture.workspace.calls[0].status = 'processing';
  });
  const first = page.getByRole('listitem').filter({ hasText: '4321' }).first();
  await first.getByRole('button', { name: 'Cancel call', exact: true }).click();
  await expect(page.getByTestId('button-outcall-schedule')).toBeDisabled();
  await first.getByRole('button', { name: 'Check cancellation' }).click();
  await expect(page.getByText('This call was not canceled. Current status: processing.')).toBeVisible();
  await expect(first).toContainText('processing');
  await expect(first.getByRole('button', { name: 'Cancel call', exact: true })).toHaveCount(0);
  const trace = await page.evaluate(() => ({ writes: (window as any).cancelWrites, reads: (window as any).callReads }));
  expect(trace).toEqual({ writes: ['call-0'], reads: ['call-0'] });
});

test('mobile guided overview points to the next actual callback setup step without placing calls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const scenarios = [
    { ready: true, overrides: { accepted: false }, next: 'Review safety acknowledgement', href: '#outcall-readiness' },
    { ready: false, overrides: { verified: false, profile: false }, next: 'Prepare a private profile', href: '/contacts' },
    { ready: false, overrides: {}, next: 'See what is blocking calling', href: '#outcall-readiness' },
    { ready: true, overrides: { verified: false }, next: 'Verify my mobile', href: '/verification' },
    { ready: true, overrides: { profile: false }, next: 'Prepare a private profile', href: '/contacts' },
    { ready: true, overrides: {}, next: 'Open verified-self call setup', href: '#outcall-schedule' },
  ];
  for (const { ready, overrides, next, href } of scenarios) {
    await mount(page, 'overview', true, ready, false, overrides);
    await expect(page.getByRole('region', { name: 'Rehearse a private callback' })).toHaveCount(0);
    const primary=page.getByRole('region',{name:'Your next callback setup step'}).getByRole('link',{name:next,exact:true});
    await expect(primary).toHaveAttribute('href',href);
    expect((await primary.boundingBox())?.height??0).toBeGreaterThanOrEqual(44);
    await expect(page.getByRole('navigation',{name:'Prepare your callback'})).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).scheduleKeys)).toEqual([]);
  }
  await page.getByText('All callback setup pages',{exact:true}).click();
  const pages=page.getByRole('navigation',{name:'Prepare your callback'});
  await expect(pages.getByRole('link',{name:/Review call schedules/})).toHaveAttribute('href','/schedules');
  expect(await page.evaluate(() => (window as any).scheduleKeys)).toEqual([]);
});

test('390px ready overview schedules the exact verified-self callback directly and opens the accepted record',async({page})=>{
 await page.setViewportSize({width:390,height:844});await mount(page,'overview',true,true,false,{multipleProfiles:true});
 await expect(page.getByText('Explore a business appointment reminder',{exact:true})).toHaveCount(0);
 const profile=page.getByLabel('Rescue profile for callback'),submit=page.getByTestId('button-outcall-schedule');
 await expect(submit).toBeDisabled();await profile.selectOption('profile-2');
 await expect(page.getByLabel('Current callback selection')).toContainText('Second callback');
 await page.getByRole('group',{name:'When to call'}).getByRole('button',{name:'In 15 min'}).click();
 expect(await page.evaluate(()=>(window as any).scheduleKeys)).toEqual([]);
 await submit.click();
 const receipt=page.getByRole('region',{name:'Confirmed callback request'});
 await expect(receipt).toContainText('not confirmation of telephone delivery');
 await expect(submit).toBeDisabled();await expect(profile).toBeDisabled();
 await expect(receipt.getByRole('link',{name:'Open accepted callback and check outcome'})).toHaveAttribute('href','/calls/scheduled-once');
 await receipt.getByRole('button',{name:'Prepare a separate callback'}).click();
 await expect(receipt).toHaveCount(0);await expect(submit).toBeEnabled();
 expect(await page.evaluate(()=>({keys:(window as any).scheduleKeys,profiles:(window as any).scheduleProfiles,verification:(window as any).verificationRequests}))).toMatchObject({keys:[expect.any(String)],profiles:['profile-2'],verification:[]});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px callback choice is explicit and a lost reply cannot switch profile',async({page})=>{
  await page.setViewportSize({width:390,height:844});await page.clock.install();
  await mount(page,'schedules',true,true,false,{multipleProfiles:true});
  const select=page.getByLabel('Rescue profile for callback');
  const submit=page.getByTestId('button-outcall-schedule');
  await expect(submit).toBeDisabled();
  await select.selectOption('profile-2');
  await page.evaluate(()=>{(window as any).failSchedule=true;});
  await submit.click();
  await expect(submit).toContainText('Retry same call request');
  await expect(select).toBeDisabled();
  await page.evaluate(()=>{(window as any).workspace.profiles=[{id:'profile-1',name:'Neutral callback'}];});
  await page.clock.runFor(16000);
  await expect(select).toHaveValue('profile-2');
  await submit.click();
  await expect(page.getByText('Durable call request scheduled.')).toBeVisible();
  const trace=await page.evaluate(()=>({ids:(window as any).scheduleProfiles,keys:(window as any).scheduleKeys}));
  expect(trace.ids).toEqual(['profile-2','profile-2']);expect(trace.keys[0]).toBe(trace.keys[1]);
  await expect(submit).toBeDisabled();
});
test('390px verification binds to the normalized requested mobile and exact receipt',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await mount(page,'verification');
  const phone=page.getByTestId('input-outcall-phone'),start=page.getByTestId('button-outcall-start-verification');
  await phone.fill('1234');await expect(start).toBeDisabled();
  await phone.fill('+1 (555) 123-4567');
  await page.evaluate(()=>{(window as any).badReceipt=true;});
  await start.click();await expect(page.getByText('The verification request could not be confirmed. No delivery is confirmed.')).toBeVisible();
  await page.evaluate(()=>{(window as any).badReceipt=false;});
  await start.click();await expect(phone).toBeDisabled();
  const confirm=page.getByTestId('button-outcall-confirm-verification'),code=page.getByTestId('input-outcall-verification-code');
  await code.fill('x');await expect(confirm).toBeDisabled();
  await code.fill('123456');await page.evaluate(()=>{(window as any).badReceipt=true;});
  await confirm.click();await expect(page.getByText('Phone ownership verification could not be confirmed.')).toBeVisible();
  await page.getByRole('button',{name:'Change number or request again'}).click();
  await expect(phone).toBeEnabled();await phone.fill('+1 (555) 123-9876');
  await page.evaluate(()=>{(window as any).badReceipt=false;});
  await start.click();await code.fill('654321');await confirm.click();
  await expect(page.getByText('Phone ownership verified.')).toBeVisible();
  const trace=await page.evaluate(()=>(window as any).verificationRequests);
  expect(trace.at(-1)).toEqual({phone:'+15551239876',code:'654321',stage:'confirm'});
});

test('390px resume an already received verification code without another SMS request or persisted secret',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await mount(page,'verification',true,true,false,{accepted:false});
  const resume=page.getByRole('button',{name:'I already have a code'});
  await page.getByTestId('input-outcall-phone').fill('+1 (202) 555-0103');
  await expect(resume).toBeDisabled();
  await mount(page,'verification',true,false);
  await page.getByTestId('input-outcall-phone').fill('+1 (202) 555-0103');
  await expect(resume).toBeDisabled();
  // Fresh component models reload/navigation while the customer retains their SMS.
  await mount(page,'verification');
  const phone=page.getByTestId('input-outcall-phone'),start=page.getByTestId('button-outcall-start-verification');
  await phone.fill('123');await expect(resume).toBeDisabled();
  await phone.fill('+1 (202) 555-0103');await expect(resume).toBeEnabled();
  await resume.click();await expect(phone).toBeDisabled();
  await expect(page.getByText(/No new SMS was requested/)).toBeVisible();
  await expect(start).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).verificationRequests)).toEqual([]);
  const confirm=page.getByTestId('button-outcall-confirm-verification');
  await expect(confirm).toBeDisabled();
  await page.getByTestId('input-outcall-verification-code').fill('654321');
  await confirm.click();
  await expect(page.getByText('Phone ownership verified.')).toBeVisible();
  expect(await page.evaluate(()=>(window as any).verificationRequests)).toEqual([{phone:'+12025550103',code:'654321',stage:'confirm'}]);
  const stored=await page.evaluate(()=>JSON.stringify({session:Object.entries(sessionStorage),local:Object.entries(localStorage)}));
  expect(stored).not.toMatch(/2025550103|654321/);
  await expect(page.getByTestId('input-outcall-verification-code')).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px OutCall rejects a wrong schedule receipt and retains one exact retry key',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await mount(page,'schedules');
 const submit=page.getByTestId('button-outcall-schedule');
 await page.evaluate(()=>{(window as any).badScheduleReceipt=true;});
 await submit.click();
 await expect(page.getByRole('alert')).toContainText('The exact callback receipt could not be confirmed.');
 await expect(submit).toContainText('Retry same call request');
 await expect(page.getByLabel('Rescue profile for callback')).toBeDisabled();
 expect(await page.evaluate(()=>(window as any).scheduleKeys.length)).toBe(1);
 await page.evaluate(()=>{(window as any).badScheduleReceipt=false;});
 await submit.click();
 await expect(page.getByText('Durable call request scheduled.')).toBeVisible();
 const trace=await page.evaluate(()=>({keys:(window as any).scheduleKeys,reviews:(window as any).scheduleReviews,settings:(window as any).workspace.settings}));
 expect(trace.keys).toHaveLength(2);expect(trace.keys[0]).toBe(trace.keys[1]);
 expect(trace.reviews).toEqual(Array(2).fill({masked:trace.settings.phoneMasked,verifiedAt:trace.settings.phoneVerifiedAt}));
});

test('390px checks the original callback read-only after response loss and provider/phone change',async({page})=>{
 await page.clock.install();await page.setViewportSize({width:390,height:844});await mount(page,'schedules');
 await page.evaluate(()=>{(window as any).failSchedule='transport';});
 await page.getByTestId('button-outcall-schedule').click();
 await expect(page.getByRole('alert')).toContainText('Response lost');
 await page.evaluate(()=>{const f=window as any;f.workspace.provider.ready=false;f.workspace.settings.phoneVerifiedAt=new Date(Date.now()+1000).toISOString();f.workspace.settings.phoneMasked='+12••••9999';f.statusMissing=true;});
 await page.clock.runFor(16_000);
 await expect(page.getByText('The original verified account or mobile changed.',{exact:false})).toBeVisible();
 await expect(page.getByTestId('button-outcall-schedule')).toBeDisabled();
 await page.getByTestId('button-outcall-check-original').click();
 await expect(page.getByRole('alert')).toContainText('Original request not found yet');
 await expect(page.getByTestId('button-outcall-check-original')).toBeVisible();
 await page.evaluate(()=>{(window as any).statusMissing=false;});
 await page.getByTestId('button-outcall-check-original').click();
 await expect(page.getByText('Original callback request confirmed.',{exact:false})).toBeVisible();
 const observed=await page.evaluate(()=>{const f=window as any;return {writes:f.scheduleKeys,reads:f.statusReads};});
 expect(observed.writes).toHaveLength(1);expect(observed.reads).toEqual([observed.writes[0],observed.writes[0]]);
});

test('390px original callback survives navigation and is checked without another POST',async({page})=>{
 await page.setViewportSize({width:390,height:844}); await mount(page,'schedules');
 await page.evaluate(()=>{(window as any).failSchedule='transport';});
 await page.getByTestId('button-outcall-schedule').click();
 await expect(page.getByRole('alert')).toContainText('Response lost');
 const original=await page.evaluate(()=>{const f=window as any;return {receipt:f.originalReceipt,key:f.scheduleKeys[0],settings:f.workspace.settings};});
 await expect(page.getByTestId('button-outcall-check-original')).toBeVisible();
 // Same-origin full navigation rebuilds the actual component and resets the
 // synthetic API; only sessionStorage retains the pending intent.
 await mount(page,'schedules');
 await page.evaluate(original=>{const f=window as any;f.originalReceipt=original.receipt;f.workspace.settings=original.settings;},original);
 await expect(page.getByTestId('button-outcall-check-original')).toBeVisible();
 await expect(page.getByLabel('Rescue profile for callback')).toBeDisabled();
 await page.getByTestId('button-outcall-check-original').click();
 await expect(page.getByText('Original callback request confirmed.',{exact:false})).toBeVisible();
 const trace=await page.evaluate(()=>{const f=window as any;return {writes:f.scheduleKeys,reads:f.statusReads,markers:Object.keys(sessionStorage).filter(k=>k.startsWith('operatoros:outcall:uncertain:v1:'))};});
 expect(trace.writes).toHaveLength(0);expect(trace.reads).toEqual([original.key]);expect(trace.markers).toHaveLength(0);
});

test('390px blocked session storage stops callback before creating a provider request',async({page})=>{
 await page.setViewportSize({width:390,height:844});await mount(page,'schedules');
 await page.evaluate(()=>{Storage.prototype.setItem=function(){throw new Error('Storage blocked');};});
 await page.getByTestId('button-outcall-schedule').click();
 await expect(page.getByRole('alert')).toContainText('No new call was requested.');
 await expect(page.getByTestId('button-outcall-schedule')).toBeDisabled();
 expect(await page.evaluate(()=>(window as any).scheduleKeys)).toHaveLength(0);
});


test('390px actual delivery desk checks one exact owned call and never requests a replacement',async({page})=>{
 await page.setViewportSize({width:390,height:844});await mount(page,'delivery');
 const desk=page.getByRole('region',{name:'Actual callback outcome'});await expect(desk).toBeVisible();
 await desk.getByLabel('Saved callback request').selectOption('call-1');
 await desk.getByRole('button',{name:'Check exact callback outcome'}).click();
 await expect(desk.getByRole('region',{name:'Verified retained callback evidence'})).toContainText('Do not request a replacement call');
 await expect(desk.getByText(/Private support reference: call-1/)).toBeVisible();
 expect(await page.evaluate(()=>({reads:(window as any).outcomeReads,schedules:(window as any).scheduleKeys,verification:(window as any).verificationRequests}))).toEqual({reads:['call-1'],schedules:[],verification:[]});
 await page.evaluate(()=>{(window as any).wrongOutcomeOwner=true;});
 await desk.getByRole('button',{name:'Check exact callback outcome'}).click();
 await expect(desk.getByRole('alert')).toContainText('exact owner-bound outcome could not be verified');
 await expect(desk.getByRole('region',{name:'Verified retained callback evidence'})).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px outstanding callback queue finds older requests without contacting a provider',async({page})=>{
 await page.setViewportSize({width:390,height:844});await mount(page,'delivery');
 const queue=page.getByRole('region',{name:'Outstanding callback work'});
 await queue.getByRole('button',{name:'Review current outstanding callbacks'}).click();
 await expect(queue.getByRole('region',{name:'Needs outcome reconciliation'})).toContainText('Current linked profile: Current reminder');
 await expect(queue.getByText(/Do not request a replacement/)).toBeVisible();
 await queue.getByRole('button',{name:'Open exact outstanding request'}).click();
 expect(await page.evaluate(()=>(window as any).navigation)).toEqual(['/calls/old-unconfirmed-request']);
 await page.evaluate(()=>{(window as any).wrongQueueOwner=true;});
 await queue.getByRole('button',{name:'Review current outstanding callbacks'}).click();
 await expect(queue.getByRole('alert')).toContainText('exact owner-bound queue could not be verified');
 await expect(queue.getByRole('button',{name:'Open exact outstanding request'})).toHaveCount(0);
 expect(await page.evaluate(()=>({reads:(window as any).queueReads,calls:(window as any).scheduleKeys,sms:(window as any).verificationRequests,cancels:(window as any).cancelWrites}))).toEqual({reads:2,calls:[],sms:[],cancels:[]});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px exact callback cancellation reviews one request and checks lost reply without another write',async({page})=>{
 await page.setViewportSize({width:390,height:844});await mount(page,'calls',true,true,false,{recordId:'call-1'});
 await expect(page.getByTestId('outcall-call-record')).toBeVisible();
 expect(await page.evaluate(()=>(window as any).callReads)).toContain('call-1');
 await page.evaluate(()=>{(window as any).recordMismatch=true;});
 await page.getByRole('button',{name:'Refresh callback record',exact:true}).click();
 await expect(page.getByText('The requested callback could not be opened.')).toBeVisible();
 await expect(page.getByTestId('outcall-call-record')).toHaveCount(0);
 await expect(page.getByRole('region',{name:'Manage this exact callback'})).toHaveCount(0);
 await page.evaluate(()=>{(window as any).recordMismatch=false;});
 await page.getByRole('button',{name:'Retry this callback record'}).click();
 await expect(page.getByTestId('outcall-call-record')).toBeVisible();
 const desk=page.getByRole('region',{name:'Manage this exact callback'});
 await desk.getByRole('button',{name:'Review exact callback cancellation'}).click();
 await desk.getByRole('button',{name:'Confirm cancellation of this exact callback'}).click();
 await expect(desk.getByRole('alert')).toContainText('Cancellation not confirmed');
 await expect(desk.getByRole('button',{name:'Confirm cancellation of this exact callback'})).toHaveCount(0);
 await desk.getByRole('button',{name:'Check uncertain cancellation'}).click();
 await expect(desk.getByRole('status')).toContainText('Cancellation recorded. No replacement call');
 expect(await page.evaluate(()=>({reads:(window as any).cancelReviewReads,writes:(window as any).reviewedCancelWrites,schedules:(window as any).scheduleKeys}))).toEqual({reads:['call-1','call-1'],writes:[{id:'call-1',token:'a'.repeat(64)}],schedules:[]});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px profile edit shows exact linked work and recovers saved change without another write',async({page})=>{
 await page.setViewportSize({width:390,height:844});await mount(page,'contacts');
 await page.evaluate(()=>{(window as any).profilePending=true;});
 await page.getByRole('button',{name:'Edit profile',exact:true}).click();
 const review=page.getByRole('region',{name:'Reviewed saved profile'});
 await expect(review).toContainText('Outstanding requests must be checked');
 await expect(review.getByRole('link',{name:/Open request/})).toHaveAttribute('href','/calls/call-1');
 await expect(page.getByTestId('button-outcall-create-profile')).toBeDisabled();
 await page.evaluate(()=>{(window as any).profilePending=false;});
 await review.getByRole('button',{name:'Refresh current profile review'}).click();
 await expect(page.getByTestId('input-outcall-profile-message')).toBeEnabled();
 await page.getByTestId('input-outcall-profile-message').fill('Updated actual reminder.');
 await page.getByTestId('button-outcall-create-profile').click();
 await expect(page.getByText('Rescue profile updated.')).toBeVisible();
 expect(await page.evaluate(()=>({reads:(window as any).profileReviewReads,writes:(window as any).profileWrites,scheduled:(window as any).scheduleKeys}))).toEqual({
   reads:['profile-1','profile-1','profile-1'],writes:[{id:'profile-1',name:'Neutral callback',message:'Updated actual reminder.',voice:'alice',language:'en-US',expectedVersion:1}],scheduled:[]});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('OutCall neutral profile starter preserves draft and recovers exact saved private profile without a call',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await mount(page,'contacts',true,true,false,{profile:false});
 await page.evaluate(()=>{(window as any).createProfileLost=true;});
 const starter=page.getByRole('region',{name:'Private callback profile starter choices'}),name=page.getByLabel('Rescue profile name'),message=page.getByLabel('Neutral assistance message');
 await starter.getByRole('button',{name:'Use personal break'}).click();
 await expect(name).toHaveValue('Personal break');await expect(message).toHaveValue(/scheduled personal reminder/);
 await expect(starter.getByRole('button',{name:'Use step outside'})).toBeDisabled();
 await message.fill('This is my private reminder to take a break.');
 expect(await page.evaluate(()=>((window as any).createProfileWrites??[]))).toEqual([]);
 await page.getByTestId('button-outcall-create-profile').click();
 const pending=page.getByRole('region',{name:'Unconfirmed private profile'});
 await expect(pending).toBeVisible();await expect(page.getByTestId('button-outcall-create-profile')).toBeDisabled();
 await pending.getByRole('button',{name:'Check exact saved profile'}).click();await expect(pending).toHaveCount(0);
 await expect(page.getByText('Personal break', {exact:false}).last()).toBeVisible();
 expect(await page.evaluate(()=>({writes:(window as any).createProfileWrites,schedules:(window as any).scheduleKeys,reads:(window as any).profileReviewReads}))).toEqual({writes:[{name:'Personal break',message:'This is my private reminder to take a break.'}],schedules:[],reads:['new-profile-exact']});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
