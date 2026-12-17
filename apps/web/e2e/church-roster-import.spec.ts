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
  let sent=0, previews=0;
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
    if(stage==='preview'){
      previews++;
      return route.fulfill({json:{previewDigest:'a'.repeat(64),rows:[{
        name:previews===1?'Wrong Volunteer':'New Volunteer',team:'Media',action:previews===2?'repeated':'add',
      },{name:'NEW VOLUNTEER',team:'media',action:'repeated'},
        {name:'Existing Volunteer',team:'Music',action:'existing'}],added:1,existing:1,repeated:1}});
    }
    if(++sent===1)return route.abort('connectionreset');
    return route.fulfill({json:{receipt:{requestId:body.requestId,added:1,existing:sent===2?2:1,repeated:1},replayed:true}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church roster fixture script');
  await page.addScriptTag({content:js.text});
  await page.getByText('Import volunteer roster CSV').click();
  await page.getByLabel('Roster CSV').setInputFiles({name:'roster.csv',mimeType:'text/csv',
    buffer:Buffer.from('Full Name,Ministry,Email\r\nNew Volunteer,Media,private-fixture@example.invalid\r\nNEW VOLUNTEER,media,fixture2@example.invalid\r\nExisting Volunteer,Music,fixture3@example.invalid\r\n')});
  await expect(page.getByLabel('Volunteer name column')).toHaveValue('0');
  await expect(page.getByLabel('Team column')).toHaveValue('1');
  expect(commands).toHaveLength(0);
  const preview=page.getByRole('button',{name:'Preview roster import'});
  for(const rejected of [1,2]){
    await preview.click();
    await expect(page.getByRole('alert')).toContainText('The preview response could not be verified.');
    await expect(page.getByRole('button',{name:'Confirm import'})).toHaveCount(0);
    expect(commands).toHaveLength(rejected);
  }
  await preview.click();
  await expect(page.getByText('1 new · 1 existing · 1 repeated in file. Nothing has been added yet.',{exact:true})).toBeVisible();
  expect(commands).toEqual(Array(3).fill({stage:'preview',body:{rows:[{name:'New Volunteer',team:'Media'},
    {name:'NEW VOLUNTEER',team:'media'},{name:'Existing Volunteer',team:'Music'}]}}));
  await page.getByRole('button',{name:'Confirm import'}).click();
  await expect(page.getByRole('alert')).toContainText('retry Confirm import');
  await page.getByRole('button',{name:'Confirm import'}).click();
  await expect(page.getByRole('alert')).toContainText('retry Confirm import');
  await expect(page.getByText('Imported 1 volunteers.',{exact:false})).toHaveCount(0);
  await page.getByRole('button',{name:'Confirm import'}).click();
  await expect(page.getByText('Imported 1 volunteers.',{exact:false})).toBeVisible();
  expect(commands.slice(3)).toEqual(Array(3).fill(commands[3]));
  expect(JSON.stringify(commands)).not.toContain('@example.invalid');
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
