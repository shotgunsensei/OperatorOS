import { expect,test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname,resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone manager turns one sealed staffing exception into a private tracked follow-up',async({page})=>{
  const origin='http://127.0.0.1:41967',tenant='church-staffing-closeout-synthetic';
  const path='/api/modules/church-ops/industry-operations';
  const service={id:'held',tenantId:tenant,kind:'service',status:'completed',version:4,title:'Sunday closeout',
    data:{date:'2027-12-05',time:'10:00',location:'Fixture'},updatedAt:'2027-12-05T15:00:00Z'};
  const summary={serviceId:service.id,serviceVersion:4,title:service.title,date:'2027-12-05',time:'10:00',
    closedAt:'2027-12-05T15:00:00Z',archiveId:'original-archive',orphanedReceiptCount:0,rows:[
      {roleId:'av',roleVersion:3,role:'Sound desk',state:'matched-arrival',arrivalId:'actual-arrival'},
      {roleId:'room',roleVersion:3,role:'Stage manager',state:'no-arrival-record',arrivalId:null},
    ]};
  const digest='f'.repeat(64),final={id:'sealed-staffing',summary,digest,sealedAt:'2027-12-05T15:01:00Z'};
  let saved=true,commits=0;
  const handoff={id:'private-followup',roleId:'room',roleVersion:3,ownerUserId:'00000000-0000-4000-a000-000000000001',
    due:'2027-12-06',status:'assigned',version:1};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Church from './src/components/industry/ChurchOperations';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenant)}} canWrite />);
  `},bundle:true,write:false,outfile:'church-staff-close-review.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path&&route.request().method()==='GET')
      return route.fulfill({json:{records:[service],nextCursor:null,capabilities:{manager:true}}});
    if(url.pathname===path+'/staffing-closeout/held'){
      expect(route.request().method()).toBe('GET');expect(url.searchParams.get('serviceVersion')).toBe('4');
      expect(route.request().headers()['x-tenant-id']).toBe(tenant);
      return route.fulfill({json:saved?{receipt:final,followups:commits?[handoff]:[]}:{review:{summary,digest}}});
    }
    if(url.pathname===path+'/staffing-closeout/held/follow-up'){
      expect(route.request().method()).toBe('POST');
      expect(route.request().postDataJSON()).toEqual({closeoutId:'sealed-staffing',closeoutDigest:digest,roleId:'room',roleVersion:3,
        ownerUserId:handoff.ownerUserId,due:handoff.due,adultStaffVerified:true,confirmed:true});
      saved=true;commits++;
      return route.fulfill({status:201,json:{followup:handoff}});
    }
    if(route.request().method()!=='GET')throw new Error('No source record should be altered.');
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing staffing closeout fixture script');
  async function show(){
    await page.addScriptTag({content:js!.text});
    await page.getByLabel('Show services').selectOption('all');
    await page.getByText('Close out adult volunteer staffing',{exact:true}).click();
    await page.getByRole('button',{name:'Load staff closeout evidence',exact:true}).click();
  }
  await page.goto(origin);await show();
  const desk=page.getByRole('region',{name:'Exact adult service staffing evidence'});
  await expect(desk).toContainText('Sound desk · Role v3 · Verified arrival receipt');
  await expect(desk).toContainText('Stage manager · Role v3 · Confirmed, no arrival recorded');
  await expect(desk).toContainText('Original service archive original-archive');
  await expect(desk.getByRole('button',{name:'Review follow-up for Sound desk',exact:true})).toHaveCount(0);
  await desk.getByRole('button',{name:'Review follow-up for Stage manager',exact:true}).click();
  const form=desk.getByRole('form',{name:'Assign archived staffing follow-up'});
  const submit=form.getByRole('button',{name:'Assign private staffing follow-up',exact:true});
  await expect(submit).toBeDisabled();
  await form.getByLabel('Verified adult staff owner account ID').fill(handoff.ownerUserId);
  await form.getByLabel('Recorded follow-up date').fill(handoff.due);
  await form.getByRole('checkbox').check();
  await submit.click();
  await expect(page.getByText('Private staffing follow-up recorded · private-followup',{exact:true})).toBeVisible();
  await expect(desk).toContainText('Private follow-up assigned · Due 2027-12-06');
  await page.reload();await show();
  await expect(desk).toContainText('Private follow-up assigned · Due 2027-12-06');
  await expect(desk.getByRole('button',{name:'Review follow-up for Stage manager',exact:true})).toHaveCount(0);
  expect(commits).toBe(1);
});
