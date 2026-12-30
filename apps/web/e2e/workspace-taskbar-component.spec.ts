import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';

test('taskbar pins persist on reload and never follow another workspace or withdrawn access', async ({ page }) => {
  const web = resolve(import.meta.dirname, '..');
  const bundle = await build({
    stdin: { resolveDir: web, loader: 'tsx', contents: `
      import React, { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { WorkspaceDesktop } from './src/components/pages/MyAppsPage';
      const trade={registry:{id:'trade',slug:'tradeflowkit'},name:'TradeFlowKit',category:'Operations'};
      const pulse={registry:{id:'pulse',slug:'pulsedesk'},name:'PulseDesk',category:'Operations'};
      const pool={registry:{id:'pool',slug:'ninja-pool-hall'},name:'Operator Pool Hall',category:'Support'};
      const secondary={registry:{id:'field',slug:'fieldnode'},name:'FieldNode',category:'Support'};
      function Fixture() {
        const [workspace,setWorkspace]=useState('north');
        const [visible,setVisible]=useState(true);
        return <><button onClick={()=>setWorkspace(x=>x==='north'?'south':'north')}>Switch test workspace</button>
          <button onClick={()=>setVisible(x=>!x)}>Toggle PulseDesk access</button>
          <WorkspaceDesktop key={workspace} pinScope={'tester:'+workspace} organization={workspace}
            cards={visible?[trade,pulse,pool,secondary]:[trade,pool,secondary]} recentCards={[trade]} nativeSlugs={['church-ops']}
            onLaunch={()=>{}} onControls={()=>{}} onClassic={()=>{}} onBrowse={()=>{}} needsSetup={false}/></>;
      }
      createRoot(document.querySelector('main')).render(<Fixture/>);
    ` },
    bundle: true, write: false, outdir: resolve(web, 'test-results/fixture'),
    jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'taskbar-fixture', setup(plugin) {
      plugin.onResolve({ filter: /^@\/components\/(AppLogo|ModuleLaunchLink|AuthProvider|TenantProvider|Toast|LunchBreakEntry)$|^@\/lib\/auth$/ },
        args => ({ path: args.path, namespace: 'fixture' }));
      plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, args => {
        const component = args.path.split('/').at(-1);
        const stubs: Record<string,string> = {
          AppLogo: 'export default function Logo({slug}) { return <i aria-hidden="true">{slug.slice(0,2)}</i>; }',
          ModuleLaunchLink: 'export default function Link({moduleId,href,onLaunch,...props}) { return <a href={href ?? "/open/"+moduleId} onClick={onLaunch} {...props}/>; }',
          AuthProvider: 'export const useAuth=()=>({});', TenantProvider: 'export const useTenant=()=>({});',
          Toast: 'export const useToast=()=>({});', LunchBreakEntry: 'export default function Entry(){return null;}',
          auth: 'export const authApi={},modulesApi={},tenantApi={},trialApi={},meApi={},getActiveTenantId=()=>null,setActiveTenantId=()=>{};',
        };
        return { contents: stubs[component!], loader: 'jsx', resolveDir: web };
      });
    }}],
  });
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const site = 'http://operatoros-taskbar.test/';
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.text;
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text;
  await page.route('**/*', route => {const url=new URL(route.request().url());if(route.request().url()===site)return route.fulfill({contentType:'text/html',body:'<main></main>'});if(url.origin===new URL(site).origin&&/^\/app-brand\/[a-z0-9-]+\.webp$/.test(url.pathname))return route.fulfill({path:resolve(web,'public',url.pathname.slice(1))});return route.abort();});
  const boot = async () => { await page.goto(site); await page.addStyleTag({content:css}); await page.addScriptTag({content:'globalThis.process={env:{NODE_ENV:"production"}};'+js}); };
  await page.setViewportSize({width:1440,height:900});
  await boot();
  if (errors.length) throw new Error(errors.join('; '));
  const secondary = page.getByRole('region', { name: 'Secondary modules' });
  await expect(secondary.getByText('FieldNode', { exact: true })).toBeVisible();
  await expect(secondary.getByText('Operator Pool Hall', { exact: true })).toHaveCount(0);
  const deskSearch=page.getByRole('searchbox',{name:'Find apps on this desktop'});
  await deskSearch.fill('FieldNode');await expect(secondary.getByText('FieldNode',{exact:true})).toBeVisible();
  await expect(page.getByRole('region',{name:'Business operations'})).toHaveCount(0);
  await deskSearch.fill('not an actual app');await expect(page.getByText('No apps match this search in All apps.')).toBeVisible();
  await page.getByRole('button',{name:'Clear search and show all'}).click();await expect(deskSearch).toHaveValue('');
  const taskbar = page.getByRole('navigation',{name:'Workspace taskbar'});
  const start = taskbar.getByRole('button',{name:'Start'});
  const pin = page.getByRole('button',{name:'Pin PulseDesk to taskbar'});
  await start.click();
  const search = page.getByRole('searchbox',{name:'Search workspace apps'});
  await expect(page.getByRole('navigation',{name:'Recently opened apps'}).getByRole('link',{name:'TradeFlowKit'})).toBeVisible();
  await search.fill('calcu');
  await search.press('Enter');
  await expect(page.getByLabel('First number')).toBeVisible();
  await expect(page.getByRole('navigation',{name:'Recently opened apps'})).toHaveCount(0);
  await search.fill('PulseDesk');
  await search.press('ArrowDown');
  await expect(page.getByRole('navigation',{name:'Matching workspace apps'}).getByRole('link',{name:'PulseDesk'})).toBeFocused();
  await expect(pin).toHaveAttribute('aria-pressed', 'false');
  await pin.focus(); await pin.press('Space');
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
  await expect(taskbar.getByRole('link',{name:'PulseDesk'})).toHaveAttribute('href','/open/pulse');
  await expect(taskbar.getByRole('link',{name:'TradeFlowKit'})).toHaveCount(0);
  await pin.press('Escape');
  await expect(start).toBeFocused();

  await page.setViewportSize({width:390,height:844});
  await boot();
  await expect(taskbar.getByRole('link',{name:'PulseDesk'})).toBeVisible();
  await page.getByRole('button',{name:'Switch test workspace'}).click();
  await start.click();
  await expect(pin).toHaveAttribute('aria-pressed','false');
  await page.getByRole('button',{name:'Switch test workspace'}).click();
  await page.getByRole('button',{name:'Toggle PulseDesk access'}).click();
  await expect(taskbar.getByRole('link',{name:'PulseDesk'})).toHaveCount(0);
  await page.getByRole('button',{name:'Toggle PulseDesk access'}).click();
  await expect(taskbar.getByRole('link',{name:'PulseDesk'})).toBeVisible();
  await start.click();
  await page.getByRole('searchbox',{name:'Search workspace apps'}).fill('church');
  const church = page.getByRole('button',{name:/Pin .*Church.* to taskbar/});
  await church.click();
  await expect(taskbar.getByRole('link',{name:/Church/})).toHaveAttribute('href','/app/apps/church-ops');
  expect(await page.locator('html').evaluate(root=>root.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({path:test.info().outputPath('operatoros-mobile-start-taskbar-pins.png')});
  await church.click();
  await expect(taskbar.getByRole('link',{name:/Church/})).toHaveCount(0);
  await start.press('Escape');
  const view=page.getByRole('button',{name:'Artwork view'});await view.click();await expect(view).toHaveAttribute('aria-pressed','true');
  const gallery=page.getByRole('region',{name:'Desktop applications'});
  await expect(gallery.getByText('Your visual app library')).toBeVisible();
  const pulseGallery=gallery.getByRole('link',{name:'PulseDesk',exact:true});await expect(pulseGallery).toHaveAttribute('href','/open/pulse');
  const pulseArt=pulseGallery.getByTestId('catalog-app-artwork-pulsedesk');await expect(pulseArt).toHaveAttribute('src','/app-brand/pulsedesk-thumbnail.webp');
  await expect.poll(()=>pulseArt.evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBeGreaterThan(0);
  await deskSearch.fill('PulseDesk');await expect(pulseGallery).toBeVisible();await expect(gallery.getByRole('region',{name:'Industry apps'})).toHaveCount(0);await deskSearch.press('Escape');await expect(deskSearch).toHaveValue('');
  await page.getByRole('button',{name:'Industry apps',exact:true}).click();
  const native=gallery.getByRole('link',{name:'Church Ops'});await expect(native).toHaveAttribute('href','/app/apps/church-ops');await expect(native.getByTestId('catalog-app-artwork-church-ops')).toBeVisible();
  await expect(pulseGallery).toHaveCount(0);await page.getByRole('button',{name:'All apps',exact:true}).click();
  await page.getByRole('button',{name:'Toggle PulseDesk access'}).click();await expect(pulseGallery).toHaveCount(0);
  await page.getByRole('button',{name:'Toggle PulseDesk access'}).click();await expect(pulseGallery).toBeVisible();
  await page.getByRole('button',{name:'Switch test workspace'}).click();await expect(view).toHaveAttribute('aria-pressed','false');
  await page.getByRole('button',{name:'Switch test workspace'}).click();await expect(view).toHaveAttribute('aria-pressed','true');
  expect(await page.locator('html').evaluate(root=>root.scrollWidth)).toBeLessThanOrEqual(390);
});


test('catalog opens entitled native apps and keeps an unknown module from crashing the workspace', async ({page}) => {
  const web=resolve(import.meta.dirname,'..');
  const bundle=await build({
    stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import AppsPage from './src/components/pages/AppsPage';
      createRoot(document.querySelector('main')).render(<AppsPage/>);
    `},
    bundle:true,write:false,outdir:resolve(web,'test-results/catalog-fixture'),
    jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'catalog-fixture',setup(plugin){
      plugin.onResolve({filter:/^@\/components\/(AuthProvider|Toast|LunchBreakEntry|IndependentToolsCatalog)$|^@\/lib\/auth$|^\.\/auth$/},
        args=>({path:args.path.split('/').at(-1)!,namespace:'catalog'}));
      plugin.onLoad({filter:/.*/,namespace:'catalog'},args=>{
        const stubs:Record<string,string>={
          AuthProvider:'export const useAuth=()=>({user:{id:"fixture"}});',
          Toast:'export const useToast=()=>({toast:()=>{}});',
          LunchBreakEntry:'export default function Entry(){return null;}',
          IndependentToolsCatalog:'export default function Entry(){return null;}',
          auth:`const module=(slug,name,status='live',unlocked=true,cta='open')=>({module:{slug,name,status,baseUrl:'https://untrusted.invalid',component:null},unlocked,cta,access_source:'plan'});export const authApi={},tenantApi={},setActiveTenantId=()=>{};export const getActiveTenantId=()=>null;export const meApi={tenants:async()=>({tenants:[]})};export const modulesApi={list:async()=>({modules:[module('consignment','Consignment','beta'),module('pulsedesk','PulseDesk'),module('unknown-fixture','Unknown fixture'),module('church-ops','Church Ops','disabled',false,'disabled')]})};`,
        };return{contents:stubs[args.path],loader:'js'};
      });
    }}],
  });
  const errors:string[]=[]; page.on('pageerror',e=>errors.push(e.message));
  const site='http://operatoros-catalog.test/';
  await page.route('**/*',r=>{const u=new URL(r.request().url());if(r.request().url()===site)return r.fulfill({contentType:'text/html',body:'<main></main>'});if(u.origin===new URL(site).origin&&/^\/(app-brand|app-logos)\/[a-z0-9-]+\.(webp|png|svg)$/.test(u.pathname))return r.fulfill({path:resolve(web,'public',u.pathname.slice(1))});return r.abort();});
  await page.setViewportSize({width:390,height:844});
  await page.goto(site);
  await page.addScriptTag({content:'globalThis.process={env:{NODE_ENV:"production"}};'+bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  await expect(page.getByTestId('button-launch-consignment')).toHaveAttribute('href','/app/apps/consignment',{timeout:5000});
  await expect(page.getByTestId('button-launch-new-tab-consignment')).toHaveAttribute('target','_blank');
  await expect(page.getByTestId('button-launch-pulsedesk')).toHaveAttribute('href','https://pulsedesk.operatoros.net/dashboard');
  await expect(page.getByTestId('module-card-unknown-fixture')).toContainText('Launch unavailable');
  await expect(page.getByTestId('button-launch-church-ops')).toHaveCount(0);
  const catalogPulse=page.getByTestId('module-card-pulsedesk');await expect(catalogPulse.getByTestId('img-app-logo-pulsedesk')).toHaveAttribute('data-app-brand','logo');
  const approvedArt=catalogPulse.getByTestId('catalog-app-artwork-pulsedesk');await expect(approvedArt).toHaveAttribute('src','/app-brand/pulsedesk-thumbnail.webp');await expect.poll(()=>approvedArt.evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByTestId('module-card-unknown-fixture').getByTestId('img-app-logo-unknown-fixture')).toHaveAttribute('data-app-brand','monogram');
  expect(await page.locator('html').evaluate(root=>root.scrollWidth)).toBeLessThanOrEqual(390);
  expect(errors).toEqual([]);
});
