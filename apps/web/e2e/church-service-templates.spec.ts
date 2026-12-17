import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web = resolve(import.meta.dirname, '..');
const require = createRequire(resolve(web, 'package.json'));
const { build } = require('esbuild') as typeof import('esbuild');

test('a manager saves and retires a template without changing dated service plans', async ({page})=>{
  const tenantId='fictional-church', origin='http://church-template.invalid';
  const path='/api/modules/church-ops/industry-operations';
  const current={id:'template',tenantId,kind:'service_template',title:'Sunday defaults',status:'active',version:1,
    updatedAt:'2026-12-12T15:00:00Z',data:{serviceName:'Sunday Worship',time:'09:15',location:'Main campus',weeklyDay:'0'}};
  const saved: Array<Record<string,unknown>>=[];
  let records: Array<Record<string,unknown>>=[{...current,id:'existing',kind:'service',status:'planned',title:'Sunday Worship',
    data:{date:'2027-01-10',time:'09:15',location:'Main campus',handoff:''}}];
  const result=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Church from './src/components/industry/ChurchOperations';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenantId)});
    createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenantId)}} canWrite />);
  `},bundle:true,write:false,outfile:'church-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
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
      const command=route.request().postDataJSON();saved.push(command);
      const record={...current,...command,id:command.kind==='service'?'service':current.id};
      records.push(record);return route.fulfill({json:record});
    }
    if(url.pathname===path+'/template'&&method==='PATCH'){
      const command=route.request().postDataJSON();saved.push(command);
      const record={...current,status:command.status,version:2};records=records.map(row=>row.id===record.id?record:row);
      return route.fulfill({json:record});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.clock.setFixedTime(new Date('2027-01-10T17:00:00Z'));
  await page.goto(origin);
  const js=result.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church fixture script');
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Saved templates',exact:true}).click();
  const templates=page.getByRole('region',{name:'Saved service templates'});
  await templates.getByRole('button',{name:'Create service template'}).click();
  const form=templates.getByRole('form',{name:'Template defaults'});
  await form.getByLabel('Template name').fill(current.title);
  await form.getByLabel('Default service name').fill(current.data.serviceName);
  await form.getByLabel('Default local start').fill(current.data.time);
  await form.getByLabel('Default location').fill(current.data.location);
  await form.getByLabel('Suggest weekly dates').selectOption('0');
  await form.getByRole('button',{name:'Save template'}).click();
  await templates.getByRole('button',{name:'Use Sunday defaults'}).click();
  const plan=page.locator('#church-service-plan-form');
  await expect(plan.getByLabel('Service name')).toHaveValue('Sunday Worship');
  await expect(plan.getByLabel('Local start')).toHaveValue('09:15');
  await expect(plan.getByLabel('Location')).toHaveValue('Main campus');
  await expect(plan.getByLabel('Local date')).toHaveValue('');
  await expect(plan.getByLabel('Team handoff')).toHaveValue('');
  expect(saved).toEqual([{kind:'service_template',status:'active',title:current.title,data:current.data}]);
  await templates.getByText('Next dates for Sunday defaults').click();
  await expect(templates.getByText('Matching service already listed')).toBeVisible();
  await expect(templates.getByRole('button',{name:'Review 2027-01-10'})).toHaveCount(0);
  await templates.getByRole('button',{name:'Review 2027-01-17'}).click();
  await expect(plan.getByLabel('Local date')).toHaveValue('2027-01-17');
  expect(saved).toHaveLength(1);
  await plan.getByLabel('Team handoff').fill('Dated plan only');
  await plan.getByRole('button',{name:'Save service plan'}).click();
  await expect(page.getByRole('heading',{name:'Sunday Worship: Coverage & handoff'})).toBeVisible();
  expect(saved[1]).toEqual({kind:'service',status:'planned',title:'Sunday Worship',data:{date:'2027-01-17',time:'09:15',location:'Main campus',handoff:'Dated plan only'}});
  await templates.getByRole('button',{name:'Retire Sunday defaults'}).click();
  expect(saved).toHaveLength(2);
  await templates.getByRole('button',{name:'Confirm retirement'}).click();
  await expect(templates.getByText('No active templates.')).toBeVisible();
  expect(saved[2]).toEqual({status:'retired',expectedVersion:1});
  await expect(page.getByRole('heading',{name:'Sunday Worship: Coverage & handoff'})).toBeVisible();
  await expect(page.getByText('Dated plan only')).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
