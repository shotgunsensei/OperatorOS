import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone producer holds and resumes the exact cue without advancing, and a safety hold blocks the desk',async({page})=>{
  const origin='http://127.0.0.1:41974',tenant='church-producer-fixture',base='/api/modules/church-ops/industry-operations/producer-control';
  const commands:Array<Record<string,unknown>>=[];
  const service={id:'service',title:'Synthetic service',date:'2027-12-05',time:'09:00',version:5};
  const cues=[{id:'cue-a',title:'First cue',time:'09:00',version:7,lead:'Crew A',instruction:'Fixture instruction'},
    {id:'cue-b',title:'Second cue',time:'09:05',version:4,lead:'Crew B',instruction:'Second fixture instruction'}];
  let version=2,acknowledged=false,complete=0;
  let hold:{cueId:string;cueVersion:number;reason:string}|null=null;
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
    if(url.pathname===base+'/mine/service'){
      if(route.request().method()==='POST'){
        const body=route.request().postDataJSON();commands.push(body);
        if(body.action==='acknowledge')acknowledged=true;
        else if(body.action==='advance'){expect(hold).toBeNull();complete++;}
        else if(body.action==='hold')hold={cueId:body.cueId,cueVersion:body.cueVersion,reason:body.reason};
        else if(body.action==='resume')hold=null;
        version++;
        return route.fulfill({json:{receiptId:'receipt-'+commands.length,action:body.action}});
      }
      return route.fulfill({json:{service,control:{status:acknowledged?'active':'offered',version,hold},complete,total:cues.length,
        current:acknowledged?cues[complete]??null:null,next:acknowledged?cues[complete+1]??null:null}});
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
  await page.getByLabel('Recorded hold reason').selectOption('technical-check');
  await page.getByRole('button',{name:'Review hold current cue',exact:true}).click();
  await page.getByRole('button',{name:'Confirm hold',exact:true}).click();
  await expect(page.getByText('Held: Technical check. This cue has not been completed.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Review completion of current cue',exact:true})).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'Now: First cue',exact:true})).toBeVisible();
  await page.getByLabel('Recorded resume reason').selectOption('checks-complete');
  await page.getByRole('button',{name:'Review resume current cue',exact:true}).click();
  await page.getByRole('button',{name:'Confirm resume',exact:true}).click();
  await expect(page.getByRole('button',{name:'Review completion of current cue',exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Now: First cue',exact:true})).toBeVisible();
  await page.getByLabel('Recorded hold reason').selectOption('safety-check');
  await page.getByRole('button',{name:'Review hold current cue',exact:true}).click();
  await page.getByRole('button',{name:'Confirm hold',exact:true}).click();
  await expect(page.getByText('Wait for independent manager clearance before proceeding.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Review resume current cue',exact:true})).toHaveCount(0);
  expect(commands.map(({requestKey,...body})=>{expect(requestKey).toEqual(expect.any(String));return body;})).toEqual([
    {action:'acknowledge',serviceVersion:5,controlVersion:2},
    {action:'hold',serviceVersion:5,controlVersion:3,cueId:'cue-a',cueVersion:7,reason:'technical-check'},
    {action:'resume',serviceVersion:5,controlVersion:4,cueId:'cue-a',cueVersion:7,reason:'checks-complete'},
    {action:'hold',serviceVersion:5,controlVersion:5,cueId:'cue-a',cueVersion:7,reason:'safety-check'},
  ]);
});
