import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone staffed check-in records the exact confirmed role once and displays a locked receipt',async({page})=>{
  const origin='http://127.0.0.1:41893',tenant='church-attendance-tenant';
  const path='/api/modules/church-ops/industry-operations';
  const writes:unknown[]=[];
  const date='2027-12-05',base={tenantId:tenant,version:1,updatedAt:'2027-12-05T14:00:00Z'};
  const records:Array<Record<string,unknown>>=[
    {...base,id:'service',kind:'service',status:'planned',title:'Staffed test',data:{date}},
    {...base,id:'vol-a',kind:'volunteer',status:'active',title:'Fictional volunteer A',data:{}},
    {...base,id:'vol-b',kind:'volunteer',status:'active',title:'Fictional volunteer B',data:{}},
    {...base,id:'room',kind:'coverage',version:3,status:'confirmed',title:'Sound desk',data:{serviceId:'service',volunteerId:'vol-a',assignment:'Fictional volunteer A'}},
    {...base,id:'confirmed-other-role',kind:'coverage',status:'confirmed',title:'Welcome desk',data:{serviceId:'service',volunteerId:'vol-a',assignment:'Fictional volunteer A'}},
    {...base,id:'unconfirmed',kind:'coverage',status:'assigned',title:'Other desk',data:{serviceId:'service',volunteerId:'vol-b',assignment:'Fictional volunteer B'}},
  ];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import CheckIn from './src/components/industry/ChurchAdultAttendance';
    import {useIndustryRecords} from './src/components/industry/useIndustryRecords';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    function Fixture() {
      const workflow=useIndustryRecords('church-ops',${JSON.stringify(tenant)},true);
      const service=workflow.records.find(row=>row.kind==='service');
      return service&&workflow.canManage?<CheckIn service={service} records={workflow.records} disabled={workflow.working} create={workflow.create}
        run={async(action,done)=>{await action();done?.();}}/>:null;
    }
    createRoot(document.getElementById('root')!).render(<Fixture/>);
  `},bundle:true,write:false,outfile:'church-attendance-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname!==path)return route.abort();
    if(route.request().method()==='GET')return route.fulfill({json:{records,nextCursor:null,capabilities:{manager:true}}});
    const body=route.request().postDataJSON();
    writes.push(body);
    const receipt={...base,...body,id:'saved-check-in'};
    records.push(receipt);
    return route.fulfill({status:201,json:receipt});
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing staffed check-in fixture script');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByText('Staffed adult check-in (0)',{exact:true}).click();
  const chooser=page.getByRole('combobox',{name:'Confirmed adult volunteer and role'});
  await expect(chooser.getByRole('option',{name:'Fictional volunteer B · Other desk'})).toHaveCount(0);
  const search=page.getByRole('searchbox',{name:'Find confirmed adult by name or role'});
  const checkIn=page.getByRole('button',{name:'Record verified arrival',exact:true});
  await search.fill('volunteer B',{timeout:2000});
  await expect(page.getByText('No confirmed adult roles match.')).toBeVisible();
  await expect(checkIn).toBeDisabled();
  await search.fill('SOUND fictional');
  await expect(chooser.getByRole('option',{name:'Fictional volunteer A · Welcome desk'})).toHaveCount(0);
  await chooser.selectOption('room');
  await search.fill('welcome');
  await expect(checkIn).toBeDisabled();
  expect(writes).toEqual([]);
  await search.fill('sound');
  await chooser.selectOption('room');
  await checkIn.click();
  await expect(page.getByRole('list',{name:'Locked attendance receipts'})).toContainText('Receipt saved-check-in');
  await expect(search).toHaveValue('');
  await expect(chooser.getByRole('option',{name:'Fictional volunteer A · Sound desk'})).toHaveCount(0);
  await expect(chooser.getByRole('option',{name:'Fictional volunteer A · Welcome desk'})).toHaveCount(1);
  await expect(page.getByRole('button',{name:'Record verified arrival',exact:true})).toBeDisabled();
  expect(writes).toEqual([{kind:'volunteer_attendance',status:'checked_in',title:'Sound desk',
    data:{serviceId:'service',serviceDate:date,serviceVersion:'1',coverageId:'room',coverageVersion:'3',volunteerId:'vol-a'}}]);
});
