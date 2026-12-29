import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';

test('FieldNode native entry shows approved art, exact external portal links and no device check', async ({page}) => {
  const web=resolve(import.meta.dirname,'..');
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import { createRoot } from 'react-dom/client';
    import FieldNodeShell from './src/components/module-shells/FieldNodeShell';
    createRoot(document.querySelector('main')!).render(<FieldNodeShell/>);
  `},bundle:true,write:false,outdir:resolve(web,'test-results/fieldnode-native-entry-fixture'),jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'navigation-only',setup(plugin){
    plugin.onResolve({filter:/^next\/link$/},()=>({path:'link',namespace:'fixture'}));
    plugin.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'jsx',resolveDir:web,contents:'export default function Link({prefetch,...props}){return <a {...props}/>;}'}));
  }}]});
  const origin='http://fieldnode-native-fixture.test',path='/modules/fieldnode/manage';
  const external:string[]=[];
  await page.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin!==origin){external.push(u.origin);return route.abort();}if(u.pathname===path)return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});if(/^\/app-brand\/fieldnode-(hero\.webp|mark\.svg)$/.test(u.pathname))return route.fulfill({path:resolve(web,'public',u.pathname.slice(1))});return route.abort();});
  await page.setViewportSize({width:390,height:844});await page.goto(origin+path);
  await page.addStyleTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.css'))!.text});
  await page.addScriptTag({content:'globalThis.process={env:{NODE_ENV:"production"}};'+bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  const shell=page.getByTestId('fieldnode-management-unavailable');
  await expect(shell.getByRole('heading',{name:'Manage my FieldNodes'})).toBeVisible();
  await expect(shell.getByRole('status',{name:'Remote management evidence'})).toContainText('No appliance state is confirmed on this screen');
  const portal=shell.getByRole('region',{name:'Existing FieldNode portal actions'});
  await expect(portal.getByRole('link',{name:'Check registered device status'})).toHaveAttribute('href','https://fieldnode.operatoros.net/manage/device-status');
  await expect(portal.getByRole('link',{name:'Review devices needing attention'})).toHaveAttribute('href','https://fieldnode.operatoros.net/manage/device-status/attention');
  await expect(portal.getByRole('link',{name:'Open verified pairing and management'})).toHaveAttribute('href','https://fieldnode.operatoros.net/manage');
  await expect(shell.getByRole('link',{name:'About FieldNode and hardware purchasing'})).toHaveAttribute('href','/modules/fieldnode');
  await expect.poll(()=>shell.locator('img[src="/app-brand/fieldnode-hero.webp"]').evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBeGreaterThan(0);
  await expect(shell.getByTestId('img-app-logo-fieldnode')).toHaveAttribute('data-app-brand','logo');
  expect(await page.locator('html').evaluate(root=>root.scrollWidth)).toBeLessThanOrEqual(390);expect(external).toEqual([]);
  await page.setViewportSize({width:1440,height:900});await expect(portal).toBeVisible();expect(external).toEqual([]);
});
