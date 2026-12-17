import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('a saved unavailable date blocks a roster choice until the coordinator clears it',async({page})=>{
  const tenantId='fictional-church',origin='http://church-availability.invalid';
  const path='/api/modules/church-ops/industry-operations';
  const base={tenantId,version:1,updatedAt:'2026-12-12T15:00:00Z'};
  let records:Array<Record<string,unknown>>=[
    {...base,id:'service',kind:'service',status:'planned',title:'Sunday Worship',data:{date:'2027-01-17',time:'09:15',location:'Main campus',handoff:''}},
    {...base,id:'one',kind:'volunteer',status:'active',title:'Taylor Example',data:{team:'Hospitality',roleNotes:''}},
    {...base,id:'two',kind:'volunteer',status:'active',title:'Riley Example',data:{team:'Hospitality',roleNotes:''}},
    {...base,id:'slot',kind:'coverage',status:'open',title:'Greeter',data:{serviceId:'service',assignment:'',volunteerId:'',handoff:''}},
  ];
  const commands:unknown[]=[];
  const result=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Church from './src/components/industry/ChurchOperations';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenantId)});
    createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenantId)}} canWrite />);
  `},bundle:true,write:false,outfile:'church-availability.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    const method=route.request().method();
    if(url.pathname===path&&method==='GET')return route.fulfill({json:{records,nextCursor:null,capabilities:{manager:true}}});
    if(url.pathname===path&&method==='POST'){
      const command=route.request().postDataJSON();commands.push(command);
      const record={...base,...command,id:'block'};records.push(record);return route.fulfill({json:record});
    }
    if(url.pathname.startsWith(path+'/')&&method==='PATCH'){
      const command=route.request().postDataJSON();commands.push(command);
      const id=url.pathname.split('/').at(-1);
      const record={...records.find(row=>row.id===id),...command,id,version:2};
      records=records.map(row=>row.id===id?record:row);return route.fulfill({json:record});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  const js=result.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church fixture script');
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:/Volunteer roster/}).click();
  const volunteer=page.getByRole('listitem').filter({has:page.getByText('Taylor Example',{exact:true})});
  await volunteer.getByText('Unavailable dates for Taylor Example',{exact:true}).click();
  await volunteer.getByLabel('First unavailable date').fill('2027-01-16');
  await volunteer.getByLabel('Last unavailable date').fill('2027-01-17');
  await volunteer.getByRole('button',{name:'Save unavailable dates'}).click();
  await expect(page.getByText('2027-01-16 through 2027-01-17')).toBeVisible();
  expect(commands).toEqual([{kind:'volunteer_blackout',status:'blocked',title:'Volunteer unavailable',
    data:{volunteerId:'one',from:'2027-01-16',through:'2027-01-17'}}]);
  await page.getByRole('button',{name:'Service plan',exact:true}).click();
  const choose=page.getByLabel('Assign Greeter');
  await expect(choose.locator('option[value="one"]')).toHaveJSProperty('disabled',true);
  await expect(choose.locator('option[value="two"]')).toHaveJSProperty('disabled',false);
  await page.getByRole('button',{name:/Volunteer roster/}).click();
  await volunteer.getByText('Unavailable dates for Taylor Example',{exact:true}).click();
  await page.getByRole('button',{name:'Clear unavailable dates 2027-01-16 through 2027-01-17'}).click();
  await expect(page.getByRole('button',{name:/Clear unavailable dates/})).toHaveCount(0);
  await page.getByRole('button',{name:'Service plan',exact:true}).click();
  await expect(choose.locator('option[value="one"]')).toHaveJSProperty('disabled',false);
  await choose.selectOption('one');
  await page.getByRole('button',{name:'Assign role',exact:true}).click();
  await expect(page.getByText('Awaiting confirmation · Taylor Example')).toBeVisible();
  expect(commands[1]).toEqual({expectedVersion:1,status:'withdrawn'});
  expect(commands[2]).toEqual({expectedVersion:1,status:'assigned',
    data:{serviceId:'service',assignment:'Taylor Example',volunteerId:'one',handoff:''}});
});
