import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone Church roster refresh clears revoked manager desks and keeps one coordinator after restoration',async({page})=>{
  const origin='http://127.0.0.1:41957',tenant='synthetic-church-refresh',api='/api/modules/church-ops/industry-operations';
  const desks=['Link a volunteer to an existing account','Consent and communication drafts','Free events and waitlists',
    'Adult small group coordination','Newcomer internal intake','Review possible duplicate roster entries','Import volunteer roster CSV'];
  let manager=true, writes=0;
  const event={id:'event',kind:'church_free_event',tenantId:tenant,version:1,status:'open',title:'Synthetic open event',
    updatedAt:'2027-01-01T10:00:00Z',data:{date:'2027-12-05',time:'10:00',location:'Hall',capacity:'2'}};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Church from './src/components/industry/ChurchOperations';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenant)}} canWrite />);
  `},bundle:true,write:false,outfile:'church-refresh.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===api&&req.method()==='GET')return route.fulfill({json:{records:[event],nextCursor:null,capabilities:{manager}}});
    if(url.pathname===api+'/free-events/event/coordinator/increase-capacity'&&req.method()==='POST'){
      expect(manager).toBe(true);
      expect(req.postDataJSON()).toMatchObject({eventVersion:1,expectedCapacity:2,capacity:3,confirmed:true});
      writes++;manager=false;event.version=2;event.data.capacity='3';
      return route.fulfill({json:{receiptId:'fixture-capacity-receipt',capacity:3,newVersion:2,promotedCount:0}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  await page.getByRole('button',{name:/Volunteer roster/}).click();
  for(const desk of desks)await expect(page.getByText(desk,{exact:true})).toHaveCount(1);
  await page.getByText('Free events and waitlists',{exact:true}).click();
  await page.getByRole('button',{name:'Review higher registration limit'}).click();
  const form=page.getByRole('form',{name:'Review exact registration limit increase'});
  await form.getByLabel('New registration limit').fill('3');
  await form.getByLabel('Reason for increasing').selectOption('seating-plan-reviewed');
  await form.getByRole('checkbox').check();
  await Promise.all([
    page.waitForResponse(response=>new URL(response.url()).pathname===api&&response.request().method()==='GET'),
    form.getByRole('button',{name:'Confirm registration limit increase'}).click(),
  ]);
  for(const desk of desks)await expect(page.getByText(desk,{exact:true})).toHaveCount(0);
  await expect(page.getByRole('status').filter({hasText:'fixture-capacity-receipt'})).toHaveCount(0);
  expect(writes).toBe(1);
  manager=true;
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  for(const desk of desks)await expect(page.getByText(desk,{exact:true})).toHaveCount(1);
  await page.getByText('Free events and waitlists',{exact:true}).click();
  await expect(page.getByRole('article',{name:'Synthetic open event'}).getByText(/3 seats · open/)).toBeVisible();
  await expect(page.getByRole('status').filter({hasText:'fixture-capacity-receipt'})).toHaveCount(1);
  expect(writes).toBe(1);
});
