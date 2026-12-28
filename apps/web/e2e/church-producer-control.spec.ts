import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone named producer acknowledges then advances only the exact current cue',async({page})=>{
  const origin='http://127.0.0.1:41904',tenant='church-producer-fixture',base='/api/modules/church-ops/industry-operations/producer-control';
  const commands:Array<Record<string,unknown>>=[];
  const service={id:'service',title:'Synthetic service',date:'2027-12-05',time:'09:00',version:5};
  const cues=[{id:'cue-a',title:'First cue',time:'09:00',version:7,lead:'Crew A',instruction:'Fixture instruction'},
    {id:'cue-b',title:'Second cue',time:'09:05',version:4,lead:'Crew B',instruction:'Second fixture instruction'}];
  let version=2,acknowledged=false,complete=0,skipped=0,lastCompletion:string|null=null,syncUnavailable=false;
  const snapshot=()=>({service,control:{status:acknowledged?'active':'offered',version},complete,skipped,total:cues.length,
    syncToken:version.toString(16).repeat(64),canSkip:acknowledged&&complete+skipped<cues.length,
    ...(lastCompletion&&complete>0?{reopen:{cueId:cues[complete-1].id,cueVersion:cues[complete-1].version,title:cues[complete-1].title,completionReceiptId:lastCompletion}}:{}),
    current:acknowledged?cues[complete+skipped]??null:null,next:acknowledged?cues[complete+skipped+1]??null:null});
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import ChurchProducer from './src/components/industry/ChurchProducer';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchProducer/>);
  `},bundle:true,write:false,outfile:'church-producer-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===base+'/mine')return route.fulfill({json:{services:[service]}});
    if(url.pathname===base+'/mine/service/control-sync'){
      if(syncUnavailable)return route.fulfill({status:404,json:{error:'Control transferred'},headers:{'Cache-Control':'no-store'}});
      const view=snapshot(),unchanged=url.searchParams.get('syncToken')===view.syncToken;
      return route.fulfill({json:{serviceId:service.id,serviceRevision:service.version,controlRevision:version,syncToken:view.syncToken,
        verifiedAt:new Date().toISOString(),unchanged,...(!unchanged?{view}:{})},headers:{'Cache-Control':'no-store'}});
    }
    if(url.pathname===base+'/mine/service'){
      if(route.request().method()==='POST'){
        const body=route.request().postDataJSON();commands.push(body);
        if(body.action==='acknowledge')acknowledged=true;
        else if(body.action==='advance'){cues[complete+skipped].version++;complete++;lastCompletion='receipt-'+commands.length;}
        else if(body.action==='reopen'){complete--;cues[complete+skipped].version++;lastCompletion=null;}
        else if(body.action==='skip'){cues[complete+skipped].version++;skipped++;lastCompletion=null;}
        version++;
        return route.fulfill({json:{receiptId:'receipt-'+commands.length,action:body.action}});
      }
      return route.fulfill({json:snapshot()});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing named producer fixture');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Load producer services',exact:true}).click();
  await page.getByRole('button',{name:'Synthetic service · 2027-12-05 at 09:00',exact:true}).click();
  await expect(page.getByRole('region',{name:'Current cue'})).toHaveCount(0);
  await page.getByRole('button',{name:'Review handoff acknowledgement',exact:true}).click();
  await page.getByRole('button',{name:'Confirm acknowledge',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Now: First cue',exact:true})).toBeVisible();
  await expect(page.getByText('Next: Second cue · 09:05',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Review completion of current cue',exact:true}).click();
  await page.getByRole('button',{name:'Confirm advance',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Receipt receipt-2.');
  await expect(page.getByRole('heading',{name:'Now: Second cue',exact:true})).toBeVisible();
  expect(commands).toEqual([{action:'acknowledge',serviceVersion:5,controlVersion:2,requestKey:expect.any(String)},
    {action:'advance',serviceVersion:5,controlVersion:3,requestKey:expect.any(String),cueId:'cue-a',cueVersion:7}]);
  await page.getByText('Correct last cue completion',{exact:true}).click();
  await page.getByLabel('Recorded correction reason').selectOption('accidental-completion');
  await page.getByRole('button',{name:'Review correction to unfinished cue'}).click();
  await expect(page.getByRole('region',{name:'Confirm producer action'})).toContainText('This does not replay anything');
  await page.getByRole('button',{name:'Confirm reopen',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Now: First cue',exact:true})).toBeVisible();
  await expect(page.getByText('0 of 2 cues completed', {exact:false})).toBeVisible();
  expect(commands[2]).toMatchObject({action:'reopen',serviceVersion:5,controlVersion:4,cueId:'cue-a',cueVersion:8,
    completionReceiptId:'receipt-2',reason:'accidental-completion',confirmed:true});
  await page.getByText('Omit this program item',{exact:true}).click();
  await page.getByLabel('Recorded omission reason').selectOption('program-item-cancelled');
  await page.getByRole('button',{name:'Review omission of current cue'}).click();
  await expect(page.getByRole('region',{name:'Confirm producer action'})).toContainText('skipped, not completed');
  await page.getByRole('button',{name:'Confirm skip',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Now: Second cue',exact:true})).toBeVisible();
  await expect(page.getByText(/0 of 2 cues completed; 1 skipped/)).toBeVisible();
  expect(commands[3]).toMatchObject({action:'skip',serviceVersion:5,controlVersion:5,cueId:'cue-a',cueVersion:9,reason:'program-item-cancelled',confirmed:true});
  await page.getByRole('button',{name:'Follow live controller updates'}).click();
  // Simulate the same active named account's second device recording its current cue.
  complete++;version++;lastCompletion=null;
  await expect(page.getByText(/1 of 2 cues completed; 1 skipped/)).toBeVisible({timeout:10000});
  await expect(page.getByText('No unfinished cues.')).toBeVisible();
  expect(commands).toHaveLength(4); // sync never writes
  syncUnavailable=true;
  await expect(page.getByText(/Live control changed or could not be verified/)).toBeVisible({timeout:10000});
  await expect(page.getByRole('region',{name:'Assigned run sheet'})).toHaveCount(0);
});
