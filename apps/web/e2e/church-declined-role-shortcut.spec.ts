import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone manager opens the exact current declined role shortlist from the service schedule without assigning',async({page})=>{
  const origin='http://127.0.0.1:41991',tenant='synthetic-decline',api='/api/modules/church-ops/industry-operations';
  const base={tenantId:tenant,status:'planned',version:1,updatedAt:'2027-01-01'};
  const service=(id:string,title:string,time:string)=>({...base,id,title,kind:'service',data:{date:'2099-12-05',time,location:'Hall',recurringCampusId:'campus',durationMinutes:'90'}});
  const records=[service('earlier','First service','09:00'),service('target','Later service','11:00'),
    {...base,id:'campus',kind:'church_campus',status:'active',title:'East',data:{timeZone:'America/New_York'}},
    ...['sound','stale','generic'].map(id=>({...base,id,title:id,version:3,kind:'coverage',status:'open',data:{serviceId:'target',volunteerId:'',assignment:''}})),
    ...['sound','stale','generic'].map(id=>({...base,id:'receipt-'+id,title:id,kind:'coverage_receipt',status:'recorded',
      data:{coverageId:id,serviceId:'target',version:id==='stale'?2:3,toStatus:'open',source:id==='generic'?'manager-release':'volunteer-self-decline'}})),
    {...base,id:'worker',title:'Synthetic candidate',status:'active',kind:'volunteer',data:{team:'AV'}},
  ];
  let manager=true,writes=0;
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Church from './src/components/industry/ChurchOperations';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenant)}} canWrite/>);
  `},bundle:true,write:false,outfile:'church-focus.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(route.request().method()!=='GET')writes++;
    if(url.pathname===api)return route.fulfill({json:{records,nextCursor:null,capabilities:{manager}}});
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:built.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  await expect(page.getByRole('heading',{name:'First service: Coverage & handoff'})).toBeVisible();
  const schedule=page.getByRole('region',{name:'Service schedule'});
  await expect(schedule.getByRole('button',{name:/Find replacement for/})).toHaveCount(1);
  await schedule.getByRole('button',{name:'Find replacement for sound',exact:true}).click();
  const board=page.getByRole('region',{name:'Coverage and handoff'});
  await expect(board.getByRole('heading',{name:'Later service: Coverage & handoff'})).toBeVisible();
  const exact=board.getByRole('article').filter({has:page.getByRole('heading',{name:'sound',exact:true})});
  await expect(exact.getByText('Compare eligible volunteers',{exact:true})).toBeFocused();
  await expect(exact.getByRole('checkbox',{name:'Synthetic candidate'})).toBeVisible();
  await board.getByRole('button',{name:'Staff next open role: sound',exact:true}).click();
  await expect(exact.getByText('Compare eligible volunteers',{exact:true})).toBeFocused();
  expect(writes).toBe(0);

  const receipt=records.find(row=>row.id==='receipt-sound')!;
  records.push({...receipt,id:'duplicate-signed-decline'});
  const refresh=page.getByRole('button',{name:'Refresh',exact:true});
  await Promise.all([page.waitForResponse(res=>new URL(res.url()).pathname===api),refresh.click()]);
  await expect(board.getByRole('heading',{name:'Later service: Coverage & handoff'})).toBeVisible();
  await expect(schedule.getByRole('button',{name:/Find replacement for/})).toHaveCount(0);
  records.pop();
  await Promise.all([page.waitForResponse(res=>new URL(res.url()).pathname===api),refresh.click()]);
  await expect(schedule.getByRole('button',{name:'Find replacement for sound',exact:true})).toHaveCount(1);
  manager=false;
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(schedule.getByRole('button',{name:/Find replacement for/})).toHaveCount(0);
  await expect(board.getByText('Compare eligible volunteers',{exact:true})).toHaveCount(0);
  expect(writes).toBe(0);
});
