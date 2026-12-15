import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Church roster review maps only name/team and retries the exact approved import after a lost reply',async({page})=>{
  const origin='http://127.0.0.1:41884',tenant='church-fixture';
  const path='/api/modules/church-ops/industry-operations/roster-import';
  const commands:Array<{stage:string;body:Record<string,unknown>}>=[];
  let sent=0;
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import ImportRoster from './src/components/industry/ChurchRosterImport';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ImportRoster tenantId={${JSON.stringify(tenant)}} canManage disabled={false} onComplete={()=>{}} />);
  `},bundle:true,write:false,outfile:'church-roster-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(!url.pathname.startsWith(path+'/')||route.request().method()!=='POST')return route.abort();
    expect(route.request().headers()['x-tenant-id']).toBe(tenant);
    const body=route.request().postDataJSON(),stage=url.pathname.slice(path.length+1);
    commands.push({stage,body});
    if(stage==='preview')return route.fulfill({json:{previewDigest:'a'.repeat(64),rows:[{name:'New Volunteer',team:'Media',action:'add'}],
      added:1,existing:0,repeated:0}});
    if(++sent===1)return route.abort('connectionreset');
    return route.fulfill({json:{receipt:{requestId:body.requestId,added:1,existing:0,repeated:0},replayed:true}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church roster fixture script');
  await page.addScriptTag({content:js.text});
  await page.getByText('Import volunteer roster CSV').click();
  await page.getByLabel('Roster CSV').setInputFiles({name:'roster.csv',mimeType:'text/csv',
    buffer:Buffer.from('Full Name,Ministry,Email\r\nNew Volunteer,Media,private-fixture@example.invalid\r\n')});
  await expect(page.getByLabel('Volunteer name column')).toHaveValue('0');
  await expect(page.getByLabel('Team column')).toHaveValue('1');
  expect(commands).toHaveLength(0);
  await page.getByRole('button',{name:'Preview roster import'}).click();
  await expect(page.getByText('Nothing has been added yet.',{exact:false})).toBeVisible();
  expect(commands).toEqual([{stage:'preview',body:{rows:[{name:'New Volunteer',team:'Media'}]}}]);
  await page.getByRole('button',{name:'Confirm import'}).click();
  await expect(page.getByRole('alert')).toContainText('retry Confirm import');
  await page.getByRole('button',{name:'Confirm import'}).click();
  await expect(page.getByText('Imported 1 volunteers.',{exact:false})).toBeVisible();
  expect(commands[1]).toEqual(commands[2]);
  expect(JSON.stringify(commands)).not.toContain('private-fixture');
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
