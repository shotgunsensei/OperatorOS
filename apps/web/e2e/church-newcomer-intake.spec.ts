import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone internal follow-up keeps opt-out visible and completion separate from acknowledging',async({page})=>{
  const origin='http://127.0.0.1:41899',tenant='church-newcomer-tenant',path='/api/modules/church-ops/industry-operations/newcomer-followups';
  const actions:unknown[]=[];
  const task={id:'task',reference:'VC-2DQ31E',alias:null,status:'assigned',version:2,visitDate:'2027-12-05',due:'2027-12-06',contact:'opted-out'};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import ChurchNewcomerOwner from './src/components/industry/ChurchNewcomerFollowup';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchNewcomerOwner/>);
  `},bundle:true,write:false,outfile:'church-newcomer-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path)return route.fulfill({json:{tasks:[task]}});
    if(url.pathname===path+'/task/action'){
      const body=route.request().postDataJSON();actions.push(body);
      task.status=body.action==='acknowledge'?'acknowledged':'completed';task.version++;
      return route.fulfill({json:{task}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church newcomer fixture');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Load my newcomer tasks',exact:true}).click();
  await expect(page.getByRole('heading',{name:'VC-2DQ31E',exact:true})).toBeVisible();
  await expect(page.getByText('Explicit opt-out: do not contact.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Review internal task completion',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Review task acknowledgement',exact:true}).click();
  await page.getByRole('button',{name:'Confirm acknowledge',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Internal task acknowledged.');
  await page.getByRole('button',{name:'Review internal task completion',exact:true}).click();
  await page.getByRole('button',{name:'Confirm complete',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Internal task completed.');
  await expect(page.getByText('Explicit opt-out: do not contact.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:/send|email|sms/i})).toHaveCount(0);
  expect(actions).toEqual([{action:'acknowledge',expectedVersion:2},{action:'complete',expectedVersion:3}]);
});
