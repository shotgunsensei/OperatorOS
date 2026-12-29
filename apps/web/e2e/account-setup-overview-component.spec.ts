import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
test('390px OperatorOS account setup exposes actual protection and persists real workspace layout',async({page})=>{
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
  import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import AccountSetupOverview from './src/components/pages/AccountSetupOverview';
  function App(){const [protection,setProtection]=useState(null),[failed,setFailed]=useState(true),[destination,setDestination]=useState('');
    return <><AccountSetupOverview name="Synthetic operator" email="operator@example.test" organization={{name:'Synthetic authorized organization',role:'member'}} organizationLoading={false}
      protection={protection} protectionFailed={failed} protectionBusy={false} onRefreshProtection={()=>{setProtection({enabled:true,pendingSetup:false,recoveryCodesRemaining:0});setFailed(false);}} onNavigate={setDestination}/>
      <output aria-label="Navigation destination">{destination}</output>{['profile','mfa','email','password','sessions'].map(id=><h2 key={id} id={id+'-heading'} tabIndex={-1}>{id} settings target</h2>)}</>;
  }createRoot(document.getElementById('root')).render(<App/>);`},bundle:true,write:false,outdir:resolve(web,'test-results/fixture'),jsx:'automatic',format:'iife',platform:'browser',define:{'process.env.NODE_ENV':'"production"'}});
 const script=bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text,css=bundle.outputFiles.find(file=>file.path.endsWith('.css'))!.text;
 const origin='http://operatoros-setup.test';
 await page.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin!==origin)return route.abort();if(url.pathname==='/app-brand/operatoros-hero.webp')return route.fulfill({path:resolve(web,'public/app-brand/operatoros-hero.webp')});
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="background:#08121e;margin:0;padding:12px;font-family:sans-serif"><main id="root"></main></body></html>'});return route.abort();});
 const boot=async()=>{await page.goto(origin+'/');await page.addStyleTag({content:css});await page.addScriptTag({content:script});};
 await page.setViewportSize({width:390,height:844});await boot();const overview=page.getByRole('region',{name:'OperatorOS account setup'});
 await expect(overview.getByText('Synthetic operator',{exact:true})).toBeVisible();await expect(overview.getByText('Synthetic authorized organization',{exact:true})).toBeVisible();
 await expect(overview.getByText('Unavailable',{exact:true})).toBeVisible();await expect(overview.getByText('Enabled',{exact:true})).toHaveCount(0);
 await overview.getByRole('button',{name:'Refresh protection status'}).click();await expect(overview.getByText('Enabled',{exact:true})).toBeVisible();await expect(overview.getByText(/0 unused recovery codes/)).toBeVisible();
 await overview.getByRole('button',{name:'Manage authenticator'}).click();await expect(page.locator('#mfa-heading')).toBeFocused();
 const layout=overview.getByRole('group',{name:'Workspace home appearance'});await layout.getByRole('button',{name:/Standard/}).click();await expect(layout.getByRole('button',{name:/Standard/})).toHaveAttribute('aria-pressed','true');
 expect(await page.evaluate(()=>localStorage.getItem('operatoros.workspaceLayout'))).toBe('standard');await boot();await expect(layout.getByRole('button',{name:/Standard/})).toHaveAttribute('aria-pressed','true');
 await overview.getByRole('button',{name:'Open selected workspace appearance'}).click();await expect(page.getByLabel('Navigation destination')).toHaveText('my-apps');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});