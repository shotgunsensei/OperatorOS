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
      function Fixture() {
        const [workspace,setWorkspace]=useState('north');
        const [visible,setVisible]=useState(true);
        return <><button onClick={()=>setWorkspace(x=>x==='north'?'south':'north')}>Switch test workspace</button>
          <button onClick={()=>setVisible(x=>!x)}>Toggle PulseDesk access</button>
          <WorkspaceDesktop key={workspace} pinScope={'tester:'+workspace} organization={workspace}
            cards={visible?[trade,pulse]:[trade]} recentCards={[trade]} nativeSlugs={['church-ops']}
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
  await page.route('**/*', route => route.request().url() === site ? route.fulfill({ contentType:'text/html', body:'<main></main>' }) : route.abort());
  const boot = async () => { await page.goto(site); await page.addStyleTag({content:css}); await page.addScriptTag({content:'globalThis.process={env:{NODE_ENV:"production"}};'+js}); };
  await page.setViewportSize({width:1440,height:900});
  await boot();
  if (errors.length) throw new Error(errors.join('; '));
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
});

