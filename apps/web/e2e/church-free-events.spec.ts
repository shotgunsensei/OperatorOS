import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Signed-in phone UI requests and refreshes waitlist status with an exact retained receipt',async({page})=>{
  const origin='http://127.0.0.1:41895',tenant='church-event-tenant';
  const path='/api/modules/church-ops/industry-operations/free-events';
  const commands:unknown[]=[];
  let state:null|'waitlisted'|'confirmed'=null;
  const row={id:'7f25f947-88d8-4177-9002-de4aef681641',title:'Synthetic members-only event',
    date:'2027-12-05',time:'09:00',location:'Hall',version:2,status:'open',registrationId:null};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import ChurchFreeEventMember from './src/components/industry/ChurchFreeEvents';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchFreeEventMember/>);
  `},bundle:true,write:false,outfile:'church-free-event-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path)return route.fulfill({json:{events:[{...row,registrationStatus:state}]}});
    if(url.pathname===path+'/request'){
      commands.push(route.request().postDataJSON());
      state='waitlisted';
      if(commands.length===1)return route.abort();
      return route.fulfill({json:{receiptId:'one-event-receipt',status:state}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church free-event fixture script');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Load available events',exact:true}).click();
  await page.getByRole('button',{name:'Request a free seat',exact:true}).click();
  await page.getByRole('button',{name:'Confirm request',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Retry this same request');
  await expect(page.getByRole('button',{name:'Load available events',exact:true})).toBeDisabled();
  await page.getByRole('button',{name:'Retry same request',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Receipt one-event-receipt');
  await expect(page.getByText('Your registration: waitlisted',{exact:true})).toBeVisible();
  state='confirmed';
  await page.getByRole('button',{name:'Load available events',exact:true}).click();
  await expect(page.getByText('Your registration: confirmed',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:/pay|send/i})).toHaveCount(0);
  expect(commands).toHaveLength(2);
  expect(commands[0]).toEqual(commands[1]);
});
