import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone task owner opens original cue archive then acknowledges and completes independently',async({page})=>{
  const origin='http://127.0.0.1:41898',tenant='church-handoff-tenant',path='/api/modules/church-ops/industry-operations/service-followups';
  const actions:unknown[]=[];
  const task={id:'task',title:'Check future timing',status:'assigned',version:1,team:'Sound',due:'2027-12-06',
    task:'Review the operational cue timing.',acknowledgedAt:null as string|null,completedAt:null as string|null};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import ChurchServiceFollowupOwner from './src/components/industry/ChurchServiceFollowup';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchServiceFollowupOwner/>);
  `},bundle:true,write:false,outfile:'church-service-handoff-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path)return route.fulfill({json:{tasks:[task]}});
    if(url.pathname===path+'/task/archive')return route.fulfill({json:{archive:{id:'archive-v1',title:'Original service',serviceVersion:2,
      date:'2027-12-05',time:'09:00',closedAt:'2027-12-05T14:00:00Z',cueArchiveTruncated:false,
      cues:[{id:'cue',time:'09:20',status:'done',version:2}]}}});
    if(url.pathname===path+'/task/action'){
      const body=route.request().postDataJSON();actions.push(body);
      if(body.action==='acknowledge'){task.status='acknowledged';task.acknowledgedAt='2027-12-05T14:10:00Z';}
      else{task.status='completed';task.completedAt='2027-12-05T14:20:00Z';}
      task.version++;
      return route.fulfill({json:{task}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church service handoff fixture');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Load my follow-ups',exact:true}).click();
  await page.getByRole('button',{name:'Open original run-sheet archive',exact:true}).click();
  await expect(page.getByRole('region',{name:'Original run-sheet archive'})).toContainText('Cue at 09:20 · done · v2');
  await expect(page.getByRole('button',{name:'Review completion',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Review acknowledgement',exact:true}).click();
  await page.getByRole('button',{name:'Confirm acknowledge',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Task acknowledged.');
  await page.getByRole('button',{name:'Review completion',exact:true}).click();
  await page.getByRole('button',{name:'Confirm complete',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Task completed.');
  await expect(page.getByRole('region',{name:'Original run-sheet archive'})).toContainText('Archive archive-v1');
  expect(actions).toEqual([{action:'acknowledge',expectedVersion:1},{action:'complete',expectedVersion:2}]);
});
