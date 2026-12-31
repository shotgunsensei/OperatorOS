import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const require = createRequire(resolve(root, 'package.json'));
let bundle = '';
let desktopCss = '';

test.beforeAll(async () => {
  const palette = readFileSync(resolve(root, 'src/components/SaasLayout.tsx'), 'utf8').match(/const colors = \{[\s\S]*?\n\};/)?.[0];
  if (!palette) throw new Error('Canonical palette not found');
  const result = await build({
    stdin: { contents: `import React from 'react';import{createRoot}from'react-dom/client';import MyApps from './src/components/pages/MyAppsPage';createRoot(document.getElementById('root')).render(React.createElement(MyApps,{onNavigate:()=>{}}));`, resolveDir: root, loader: 'tsx' },
    bundle: true, write: false, outdir: 'fixture', platform: 'browser', format: 'iife', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"test"' },
    alias: { '@': resolve(root, 'src'), react: dirname(require.resolve('react')), 'react-dom': dirname(require.resolve('react-dom')) },
    plugins: [{ name: 'synthetic-workspace-boundaries', setup(plugin) {
      plugin.onResolve({ filter: /(?:^|[\\/])(AuthProvider|TenantProvider|Toast|SaasLayout)(?:\.tsx)?$/ }, args => ({ path: args.path.split(/[\\/]/).pop()!.replace(/\.tsx$/, ''), namespace: 'fixture' }));
      plugin.onResolve({ filter: /^(next\/link|next\/image|@\/lib\/auth|@\/lib\/launch)$/ }, args => ({ path: args.path, namespace: 'fixture' }));
      plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: {
        SaasLayout: `export ${palette}`,
        AuthProvider: `import{useSyncExternalStore}from'react';export const useAuth=()=>{useSyncExternalStore(window.fixture.subscribe,window.fixture.snapshot);return{user:window.fixture.user,captureIdentity:window.fixture.captureIdentity}};`,
        TenantProvider: `import{useSyncExternalStore}from'react';export const useTenant=()=>{useSyncExternalStore(window.fixture.subscribe,window.fixture.snapshot);return{activeTenant:{id:window.fixture.tenantId,name:'Synthetic workspace',role:window.fixture.role},activeRole:window.fixture.role,tenants:window.fixture.memberships,allTenants:[],switchTenant:async tenant=>{window.fixture.switches.push(tenant)},loading:window.fixture.tenantLoading}};`,
        Toast: `const toast=(...args)=>window.fixture.toasts.push(args);export const useToast=()=>({toast});`,
        'next/link': `import React from'react';export default function Link({children,...props}){return React.createElement('a',props,children)}`,
        'next/image': `import React from'react';export default function Image({src,fill,priority,unoptimized,...props}){return React.createElement('img',{...props,src:typeof src==='string'?src:src.src})}`,
        '@/lib/launch': `export const isNativeLaunchRuntime=()=>false;export const navigateToModuleProgrammatically=async()=>{};`,
        '@/lib/auth': `export const getActiveTenantId=()=>window.fixture.tenantId;const pending=(group,kind)=>new Promise((resolve,reject)=>window.fixture[group].push({resolve,reject,kind,user:window.fixture.user}));export const modulesApi={list:()=>pending('requests','modules')};export const trialApi={status:()=>pending('trials','status'),start:()=>pending('actions','start')};export const authApi={requestEmailVerification:()=>pending('actions','verify')};export const tenantApi={};`,
      }[args.path]!, loader: 'js' }));
    } }],
  });
  bundle = result.outputFiles.find(file => file.path.endsWith('.js'))!.text;
  desktopCss = result.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? '';
});

async function mount(page: Page, standard = true) {
  if (standard) await page.addInitScript(() => localStorage.setItem('operatoros.workspaceLayout', 'standard'));
  await page.route('**/*', route => {
    const { hostname, pathname } = new URL(route.request().url());
    if (hostname !== 'localhost') return route.abort();
    if (/^\/(?:app-logos|brand|app-brand)\/[a-z0-9-]+\.(?:png|svg|webp)$/.test(pathname)) {
      return route.fulfill({ path: resolve(root, 'public', pathname.slice(1)) });
    }
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body style="margin:0"><div id="root" style="height:100dvh"></div></body></html>' });
  });
  await page.goto('http://localhost:55497/app');
  await page.evaluate(() => {
    let revision = 0, identityEpoch = 0;
    const listeners = new Set<() => void>();
    const fixture: any = { user: { id: 'user-a', currentTenantId: 'tenant-a' }, tenantId: 'tenant-a', role: 'member', memberships: [], tenantLoading: false, requests: [], trials: [], actions: [], toasts: [], switches: [],
      subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
      snapshot: () => revision,
      captureIdentity: (candidate: unknown) => { const version = identityEpoch; return () => candidate === fixture.user && version === identityEpoch; },
      change: (tenantId: string, userId = 'user-a') => { fixture.tenantId = tenantId; fixture.user = { id: userId, currentTenantId: tenantId }; fixture.memberships=[]; fixture.role='member'; identityEpoch++; revision++; listeners.forEach(listener => listener()); },
      setMemberships: (memberships: unknown[], role='owner', loading=false) => { fixture.memberships=memberships; fixture.role=role; fixture.tenantLoading=loading; revision++; listeners.forEach(listener=>listener()); },
      changeTenantOnly: (tenantId: string) => { fixture.tenantId = tenantId; revision++; listeners.forEach(listener => listener()); },
      complete: (index: number, slug: string, reject = false) => { const request = fixture.requests[index]; if(reject) request.reject(new Error('Synthetic delayed failure')); else request.resolve({ modules: [{ module: { slug, name: slug, status: 'live' }, unlocked: true, cta: 'open', access_source: 'plan' }] }); },
      trial: (index: number, state: string, personalTenantId: string | null = null, reject = false) => { if(reject)fixture.trials[index].reject(new Error('Synthetic delayed trial failure'));else fixture.trials[index].resolve({trial:{state,personalTenantId}}); },
      action: (index: number, state = 'active', personalTenantId: string | null = null, reject = false) => { if(reject)fixture.actions[index].reject({error:'Synthetic prior-identity failure'});else fixture.actions[index].resolve({trial:{state,personalTenantId}}); },
    };
    (window as any).fixture = fixture;
  });
  await page.addStyleTag({ content: desktopCss });
  await page.addScriptTag({ content: bundle });
  await expect.poll(() => page.evaluate(() => (window as any).fixture.requests.length)).toBe(1);
  expect(await page.evaluate(() => (window as any).fixture.trials.length)).toBe(0);
}

for (const lateFailure of [false, true]) {
  test(`late organization A ${lateFailure ? 'failure' : 'success'} cannot replace organization B access`, async ({ page }) => {
    await mount(page);
    await page.evaluate(() => (window as any).fixture.change('tenant-b'));
    await expect.poll(() => page.evaluate(() => (window as any).fixture.requests.length)).toBe(2);
    await page.evaluate(() => (window as any).fixture.complete(1, 'tradeflowkit'));
    await expect(page.getByTestId('button-launch-tradeflowkit')).toBeVisible();
    await page.evaluate(failed => (window as any).fixture.complete(0, 'techdeck', failed), lateFailure);
    await expect(page.getByTestId('button-launch-tradeflowkit')).toBeVisible();
    await expect(page.getByTestId('button-launch-techdeck')).toHaveCount(0);
    await expect(page.getByTestId('command-center-load-error')).toHaveCount(0);
  });
}

test('new accepted identity in the same organization discards cached launch access', async ({ page }) => {
  await mount(page);
  await page.evaluate(() => (window as any).fixture.complete(0, 'techdeck'));
  await expect(page.getByTestId('button-launch-techdeck')).toBeVisible();
  await page.evaluate(() => (window as any).fixture.change('tenant-a', 'user-b'));
  await expect(page.getByTestId('button-launch-techdeck')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).fixture.requests.length)).toBe(2);
  await page.evaluate(() => (window as any).fixture.complete(1, 'tradeflowkit'));
  await expect(page.getByTestId('button-launch-tradeflowkit')).toBeVisible();
});

test('tenant-only replacement with unchanged accepted user rejects late module data', async ({page}) => {
  await mount(page);
  await page.evaluate(() => (window as any).fixture.changeTenantOnly('tenant-b'));
  await expect.poll(() => page.evaluate(() => (window as any).fixture.requests.length)).toBe(2);
  await page.evaluate(() => (window as any).fixture.complete(1,'tradeflowkit'));
  await expect(page.getByTestId('button-launch-tradeflowkit')).toBeVisible();
  await page.evaluate(() => (window as any).fixture.complete(0,'techdeck'));
  await expect(page.getByTestId('button-launch-tradeflowkit')).toBeVisible();
  await expect(page.getByTestId('button-launch-techdeck')).toHaveCount(0);
});

async function setTrial(page: Page, tenantId = 'tenant-a', status: 'active'|'expired' = 'active', role = 'owner', loading = false) {
  await page.evaluate(({tenantId,status,role,loading})=>{
    const t=Date.now();
    const day=86_400_000;
    const endsAt=new Date(t+(status==='active' ? 2.3 : -0.5)*day).toISOString();
    const startedAt=new Date(Date.parse(endsAt)-30*day).toISOString();
    (window as any).fixture.setMemberships([{id:tenantId,name:'Trial workspace',role,trial:{status,durationDays:30,startedAt,endsAt}}],role,loading);
  },{tenantId,status,role,loading});
}

test('server-confirmed current trial shows countdown and subscription link without manual-start mutation',async({page})=>{
  await mount(page); await setTrial(page);
  const notice=page.getByTestId('workspace-trial-notice');
  await expect(notice.getByText('30-day platform trial',{exact:true})).toBeVisible();
  await expect(notice.getByText('3 days left',{exact:true})).toBeVisible();
  await expect(notice.getByRole('link',{name:'View subscription plans'})).toHaveAttribute('href','https://app.operatoros.net/?page=billing');
  await expect(notice.locator('time')).toHaveAttribute('datetime', /T/);
  expect(await page.evaluate(()=>(window as any).fixture.actions.length)).toBe(0);
});

test('mixed tenant switch never displays a different tenant trial, and paid state suppresses the prompt',async({page})=>{
  await mount(page); await setTrial(page);
  const notice=page.getByTestId('workspace-trial-notice');
  await expect(notice).toBeVisible();
  await page.evaluate(()=>(window as any).fixture.changeTenantOnly('tenant-b'));
  await expect(notice).toHaveCount(0);
  await page.evaluate(()=>(window as any).fixture.changeTenantOnly('tenant-a'));
  await expect(notice).toBeVisible();
  await page.evaluate(()=>(window as any).fixture.setMemberships([{id:'tenant-a',name:'Paid workspace',role:'owner',trial:null}]));
  await expect(notice).toHaveCount(0);
});

test('replacement identity, pending tenant read, and nonowner membership cannot show conversion',async({page})=>{
  await mount(page); await setTrial(page);
  const notice=page.getByTestId('workspace-trial-notice');
  await expect(notice).toBeVisible();
  await page.evaluate(()=>(window as any).fixture.change('tenant-a','user-a'));
  await expect(notice).toHaveCount(0);
  await setTrial(page,'tenant-a','active','owner',true);
  await expect(notice).toHaveCount(0);
  await setTrial(page,'tenant-a','active','member');
  await expect(notice).toHaveCount(0);
  await setTrial(page,'tenant-a');
  await expect(notice).toBeVisible();
  await page.evaluate(()=>(window as any).fixture.change('tenant-a','user-b'));
  await expect(notice).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).fixture.toasts)).toEqual([]);
});

test('expired enrolled trial retains only the read-only subscription recovery path',async({page})=>{
  await mount(page); await setTrial(page,'tenant-a','expired');
  const notice=page.getByTestId('workspace-trial-notice');
  await expect(notice.getByText('Trial ended',{exact:true})).toBeVisible();
  await expect(notice.getByRole('link',{name:'Review subscriptions'})).toHaveAttribute('href','https://app.operatoros.net/?page=billing');
  expect(await page.evaluate(()=>(window as any).fixture.actions.length)).toBe(0);
});

test('trial conversion remains visible in mobile desktop and Start search, disappears for paid tenant',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await mount(page,false);
  await page.evaluate(()=>(window as any).fixture.complete(0,'techdeck'));
  await setTrial(page);
  const notice=page.getByTestId('desktop-trial-notice');
  await expect(notice).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const start=page.getByRole('button',{name:'Start',exact:true});
  await start.click();
  const link=page.getByTestId('start-trial-subscription');
  await expect(link).toHaveAttribute('href','https://app.operatoros.net/?page=billing');
  await page.getByRole('searchbox',{name:'Search workspace apps'}).fill('pricing');
  await expect(link).toBeVisible();
  await page.evaluate(()=>(window as any).fixture.setMemberships([{id:'tenant-a',name:'Paid workspace',role:'owner',trial:null}]));
  await expect(notice).toHaveCount(0);
  await expect(link).toHaveCount(0);
});

for (const width of [390, 1440]) {
  test('branded desktop uses an icon launcher and keyboard-ready Start at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 940 });
    await page.addInitScript(() => {
      // A new browser with no saved layout starts on the desktop.
      localStorage.setItem('operatoros.recentApps.v2:'+JSON.stringify(['user-a','tenant-a']), JSON.stringify(['tradeflowkit']));
    });
    await mount(page, false);
    await page.evaluate(() => {
      const ids = ['tradeflowkit', 'church-ops', 'consignment', 'permit-warranty', 'food-truck-ops', 'hoa-property-management', 'pet-service-manager'];
      (window as any).fixture.requests[0].resolve({ modules: ids.map(slug => ({
        module: { slug, name: slug, status: 'live' }, unlocked: true, cta: 'open', access_source: 'plan',
      })) });
    });

    const desktop = page.getByTestId('workspace-desktop');
    const taskbar = desktop.getByRole('navigation', { name: 'Workspace taskbar' });
    const start = taskbar.getByRole('button', { name: 'Start', exact: true });
    await expect(taskbar.getByRole('link', { name: 'TradeFlowKit', exact: true })).toBeVisible();
    await expect(desktop.getByRole('region', { name: 'Industry apps' }).getByRole('link')).toHaveCount(6);
    const lunch=desktop.getByRole('region',{name:'Lunch Break'});
    await expect(lunch.locator('a[href^="/lunch-break#"]')).toHaveCount(6);
    await expect(lunch.getByRole('link',{name:'Shotgun Ninjas: Shadow Ducks',exact:true})).toHaveAttribute('href','/lunch-break#shadow-ducks');
    await expect(desktop.locator('details')).toHaveCount(0);
    await expect(desktop.getByTestId('img-app-logo-church-ops')).toHaveAttribute('data-app-brand', 'logo');
    await expect(desktop.getByTestId('img-app-logo-pet-service-manager')).toHaveAttribute('data-app-brand', 'logo');

    const collections = desktop.getByRole('group', { name: 'App collections' });
    await collections.getByRole('button', { name: 'Industry apps' }).click();
    await expect(desktop.getByRole('region', { name: 'Lunch Break' })).toHaveCount(0);
    await expect(desktop.getByRole('region', { name: 'Industry apps' }).getByRole('link')).toHaveCount(6);
    await collections.getByRole('button', { name: 'All apps' }).click();
    await desktop.getByRole('button', { name: /^Workspace (setup|controls)$/ }).click();
    const controls = page.getByRole('dialog', { name: 'Workspace controls' });
    await expect(controls).toBeVisible();
    await controls.getByRole('button', { name: 'Close workspace controls' }).press('Escape');
    await expect(controls).not.toBeVisible();
    const dockBefore = await taskbar.boundingBox();
    await desktop.getByLabel('Desktop applications').evaluate(el => el.scrollTo(0, el.scrollHeight));
    expect((await taskbar.boundingBox())?.y).toBe(dockBefore?.y);
    expect(dockBefore!.y + dockBefore!.height).toBeLessThanOrEqual(940);
    await desktop.getByLabel('Desktop applications').evaluate(el => el.scrollTo(0, 0));

    await start.press('Enter');
    const menu = desktop.getByRole('region', { name: 'Start menu' });
    const search = menu.getByRole('searchbox', { name: 'Search workspace apps' });
    await expect(search).toBeFocused();
    await search.fill('shadow ducks');
    await expect(menu.getByRole('link',{name:'Shotgun Ninjas: Shadow Ducks',exact:true})).toHaveAttribute('href','/lunch-break#shadow-ducks');
    await search.fill('permit');
    const result = menu.getByRole('link', { name: 'Permit & Warranty' });
    await expect(result).toHaveAttribute('href', '/app/apps/permit-warranty');
    await expect(menu.getByRole('link')).toHaveCount(1);
    await search.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(start).toBeFocused();

    await start.press('Enter');
    await search.fill('calculator');
    await menu.getByRole('button', { name: 'Calculator' }).click();
    await menu.getByLabel('First number').fill('12');
    await menu.getByLabel('Second number').fill('20');
    await expect(menu.getByText('32', { exact: true })).toBeVisible();
    await menu.getByLabel('Second number').press('Escape');
    await expect(start).toBeFocused();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath('desktop-' + width + '.png') });
    await start.click();
    await page.screenshot({ path: test.info().outputPath('launcher-' + width + '.png') });
    await menu.getByRole('button', { name: 'Close Start menu' }).click();
    await desktop.getByRole('button', { name: 'Classic view' }).click();
    await expect(page.getByTestId('page-my-apps')).toHaveAttribute('data-workspace-surface', 'classic');
    await expect(page.getByRole('button', { name: 'Workspace desktop view' })).toBeVisible();
  });
}


test('390px scoped recent workspace apps reopens native home without crossing organization or withdrawn access',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.addInitScript(()=>{localStorage.setItem('operatoros.recentApps',JSON.stringify(['tradeflowkit']));});
 await mount(page,false);
 const complete=(index:number,slugs:string[])=>page.evaluate(({index,slugs})=>(window as any).fixture.requests[index].resolve({modules:slugs.map(slug=>({module:{slug,name:slug,status:'live'},unlocked:true,cta:'open',access_source:'plan'}))}),{index,slugs});
 await complete(0,['tradeflowkit','church-ops']);
 const resume=page.getByRole('region',{name:'Reopen recent workspace apps'});
 await expect(page.getByRole('region',{name:'Industry apps'}).getByRole('link',{name:'Church Ops'})).toBeVisible();
 await expect(resume).toHaveCount(0); // Never import a legacy unscoped recent.
 await page.evaluate(()=>document.addEventListener('click',event=>{if((event.target as HTMLElement)?.closest('a'))event.preventDefault();}));
 await page.getByRole('region',{name:'Industry apps'}).getByRole('link',{name:'Church Ops'}).click();
 await expect(resume.getByRole('link',{name:'Reopen Church Ops'})).toHaveAttribute('href','/app/apps/church-ops');
 expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('operatoros.recentApps.v2:'+JSON.stringify(['user-a','tenant-a']))??'[]'))).toEqual(['church-ops']);
 await page.evaluate(()=>(window as any).fixture.change('tenant-b'));
 await expect.poll(()=>page.evaluate(()=>(window as any).fixture.requests.length)).toBe(2);await complete(1,['church-ops']);
 await expect(page.getByRole('region',{name:'Industry apps'}).getByRole('link',{name:'Church Ops'})).toBeVisible();await expect(resume).toHaveCount(0);
 await page.evaluate(()=>(window as any).fixture.change('tenant-a'));
 await expect.poll(()=>page.evaluate(()=>(window as any).fixture.requests.length)).toBe(3);await complete(2,['tradeflowkit']);
 await expect(page.getByTestId('button-launch-tradeflowkit')).toBeVisible();await expect(resume).toHaveCount(0);
 await page.evaluate(()=>(window as any).fixture.change('tenant-a'));
 await expect.poll(()=>page.evaluate(()=>(window as any).fixture.requests.length)).toBe(4);await complete(3,['church-ops']);
 await expect(resume.getByRole('link',{name:'Reopen Church Ops'})).toBeVisible();
 await resume.getByRole('button',{name:'Clear recent apps'}).click();await expect(resume).toHaveCount(0);
 expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('operatoros.recentApps.v2:'+JSON.stringify(['user-a','tenant-a']))??'[]'))).toEqual([]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
