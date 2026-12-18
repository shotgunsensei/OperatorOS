import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('PulseDesk first-paint mobile header does not move when workspace access finishes loading',async({page})=>{
  const origin='http://127.0.0.1:41971';
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import PulseDeskShell from './src/components/module-shells/PulseDeskShell';
    function App(){
      const [ready,setReady]=useState(false);
      window.pulseReady=ready;
      window.finishPulseLoad=()=>setReady(true);
      return <PulseDeskShell routePath="/dashboard"/>;
    }
    createRoot(document.getElementById('root')!).render(<App/>);
  `},bundle:true,write:false,outfile:'pulse-paint-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    loader:{'.module.css':'local-css'},
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
    plugins:[{name:'pulse-loading-fixture',setup(plugin){
      plugin.onResolve({filter:/^(next\/(link|navigation|dynamic)|@\/components\/(AuthProvider|TenantProvider|ModuleAccessContext)|@\/lib\/auth|.*\/(Module(PageGuide|WorkflowJourney)|PulseDesk(ServiceDeskWorkspace|DepartmentEscalationQueue|ConnectorConsole)|BusinessDirectory))$/},
        args=>({path:args.path,namespace:'pulse-fixture'}));
      plugin.onLoad({filter:/.*/,namespace:'pulse-fixture'},args=>{
        const code:Record<string,string>={
          'next/link':'export default function Link({href,children,...rest}){return <a href={href} {...rest}>{children}</a>;}',
          'next/navigation':'export const usePathname=()=>"/app/apps/pulsedesk";',
          'next/dynamic':'export default function dynamic(_,opts){return opts.loading;}',
          '@/components/AuthProvider':'export const useAuth=()=>({user:window.pulseReady?{id:"fixture-owner",name:"Fixture Owner",currentTenantId:"fixture-tenant"}:null,loading:!window.pulseReady});',
          '@/components/TenantProvider':'export const useTenant=()=>({activeTenant:window.pulseReady?{id:"fixture-tenant",name:"Fixture Organization"}:null,activeRole:"owner",loading:!window.pulseReady});',
          '@/components/ModuleAccessContext':'export const useModuleAccessLevel=()=>"manager";',
          '@/lib/auth':'export const getActiveTenantId=()=>null;',
        };
        return {contents:code[args.path]??'export default function OmitGuide(){return null;}',loader:'tsx',resolveDir:web};
      });
    }}],
  });
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  const css=bundle.outputFiles.find(file=>file.path.endsWith('.css'));
  expect(js).toBeTruthy();expect(css).toBeTruthy();
  await page.route('**/*',route=>route.request().url()===origin+'/'?route.fulfill({
    contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}*,*::before,*::after{box-sizing:border-box}</style><div id="root"></div>',
  }):route.abort());
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addStyleTag({content:css!.text});
  await page.addScriptTag({content:js!.text});
  const shell=page.getByTestId('pulsedesk-module-shell');
  const header=page.getByTestId('pulsedesk-module-header');
  const breadcrumb=shell.getByRole('navigation',{name:'PulseDesk breadcrumb'});
  const apps=shell.getByRole('link',{name:'My Apps',exact:true});
  await expect(shell.locator('[data-module-state="loading"]')).toBeVisible();
  const dimensions=async()=>Promise.all([header,breadcrumb,apps].map(async locator=>{
    const box=await locator.boundingBox();expect(box).not.toBeNull();
    return [Math.round(box!.x),Math.round(box!.y),Math.round(box!.width)];
  }));
  const first=await dimensions();
  await page.evaluate(()=> (window as unknown as {finishPulseLoad:()=>void}).finishPulseLoad());
  await expect(shell.locator('[data-module-state="loading"]')).toHaveCount(0);
  await expect(shell.getByTestId('pulsedesk-overview-route')).toHaveCount(1);
  expect(await dimensions(),'header, breadcrumbs and actions keep their first-paint positions').toEqual(first);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
