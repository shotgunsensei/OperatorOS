import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone producer monitor is private, read-only, drops disconnected labels and clears verified history on loss of authority',async({page})=>{
  const origin='http://127.0.0.1:41974',tenant='church-monitor-local-fixture',base='/api/modules/church-ops/industry-operations/producer-control';
  const service={id:'service',title:'Fixture studio',date:'2027-12-05',time:'09:00',version:5};
  const current={id:'cue-a',title:'Opening cue',time:'09:00',version:7,lead:'Private crew name',instruction:'Private cue instruction'};
  const next={id:'cue-b',title:'Reading cue',time:'09:05',version:3,lead:'Private next crew',instruction:'Private next instruction'};
  const first='2027-12-05T13:59:15.000Z',later='2027-12-05T13:59:58.000Z';
  let mode:'first'|'disconnected'|'reconnected'|'mismatch'|'legacy'|'changed-receipt'|'rollback'|'duplicate'|'same-version'|'clock-regressed'|'revoked'='first';
  const writes:string[]=[];
  let monitorReads=0;
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import ChurchProducer from './src/components/industry/ChurchProducer';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchProducer />);
  `},bundle:true,write:false,outfile:'church-producer-monitor-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url()),method=route.request().method();
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(method!=='GET'){
      writes.push(method+' '+url.pathname);return route.abort();
    }
    expect(route.request().headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===base+'/mine')return route.fulfill({json:{services:[service]}});
    if(url.pathname===base+'/mine/service')return route.fulfill({json:{service,control:{status:'active',version:8},complete:0,total:2,current,next}});
    if(url.pathname!==base+'/mine/service/monitor')return route.abort();
    monitorReads++;
    if(mode==='disconnected')return route.fulfill({status:503,json:{error:'Fixture temporarily unavailable'}});
    if(mode==='revoked')return route.fulfill({status:404,json:{error:'No exact active source'}});
    return route.fulfill({json:{serviceId:service.id,serviceRevision:5,controlRevision:mode==='first'||mode==='rollback'?8:9,
      verifiedAt:mode==='first'||mode==='clock-regressed'?first:later,current:mode==='first'||mode==='rollback'||mode==='same-version'?{id:current.id,title:current.title,revision:current.version}:
        {id:next.id,title:next.title,revision:next.version},
      next:mode==='first'||mode==='duplicate'?{id:next.id,title:next.title,revision:next.version}:null,held:mode==='reconnected'||mode==='changed-receipt'||mode==='legacy'||mode==='mismatch'||mode==='same-version'||mode==='clock-regressed',
      ...(mode==='reconnected'||mode==='mismatch'||mode==='changed-receipt'?{hold:{cueId:mode==='mismatch'?current.id:next.id,cueRevision:next.version,reason:mode==='changed-receipt'?'crew-not-ready':'safety-check',recordedAt:first}}:{})}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.clock.install();
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing producer monitor phone fixture');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Load producer services',exact:true}).click();
  await page.getByRole('button',{name:'Fixture studio · 2027-12-05 at 09:00',exact:true}).click();
  expect(monitorReads).toBe(0);
  await page.getByRole('button',{name:'Open private Now/Next monitor',exact:true}).click();
  const monitor=page.getByRole('region',{name:'Private Now/Next monitor',exact:true});
  await expect(monitor.getByRole('heading',{name:'Now: Opening cue',exact:true})).toBeVisible();
  await expect(monitor.getByRole('heading',{name:'Next: Reading cue',exact:true})).toBeVisible();
  await expect(monitor.getByRole('heading',{name:'Private Now/Next monitor',exact:true})).toBeFocused();
  const now=monitor.getByRole('article',{name:'Current verified cue'});
  const queued=monitor.getByRole('article',{name:'Next verified cue'});
  await expect(queued).toBeVisible();
  const phoneNow=(await now.boundingBox())!,phoneNext=(await queued.boundingBox())!;
  expect(phoneNext.y).toBeGreaterThanOrEqual(phoneNow.y+phoneNow.height);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({width:1000,height:800});
  const desktopNow=(await now.boundingBox())!,desktopNext=(await queued.boundingBox())!;
  expect(desktopNext.x).toBeGreaterThanOrEqual(desktopNow.x+desktopNow.width);
  expect(desktopNext.y).toBeCloseTo(desktopNow.y,0);
  await page.setViewportSize({width:390,height:844});

  await expect(monitor).toContainText('Run sheet v5 · Control v8');
  await expect(monitor.locator('time')).toHaveAttribute('datetime',first);
  await expect(page.getByText('Private cue instruction',{exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Review completion of current cue',exact:true})).toHaveCount(0);
  mode='disconnected';
  await page.clock.fastForward(3600);
  await expect(monitor.getByRole('status')).toContainText('Disconnected. Cue labels hidden.');
  await expect(monitor).toContainText('Last verified:');
  await expect(monitor.locator('time')).toHaveAttribute('datetime',first);
  await expect(monitor.getByRole('heading',{name:/^(Now|Next):/})).toHaveCount(0);
  mode='reconnected';
  const recheck=monitor.getByRole('button',{name:'Check cue status now',exact:true});
  await recheck.focus({timeout:2500});
  await recheck.press('Enter');
  await expect.poll(()=>monitorReads).toBe(3);
  await expect(monitor.getByRole('heading',{name:'Now: Reading cue',exact:true})).toBeVisible();
  await expect(monitor).toContainText('Cue v3 · Held');
  await expect(monitor.locator('time').first()).toHaveAttribute('datetime',later);
  const hold=monitor.getByRole('region',{name:'Verified cue hold'});
  await expect(hold).toContainText('Safety check',{timeout:3500});
  await expect(hold).toContainText('Wait for independent manager clearance.');
  await expect(hold.locator('time')).toHaveAttribute('datetime',first);
  mode='rollback';
  await page.clock.fastForward(3600);
  await expect(monitor.getByRole('status')).toContainText('Disconnected. Cue labels hidden.',{timeout:3500});
  await expect(monitor.getByRole('heading',{name:/^(Now|Next):/})).toHaveCount(0);
  mode='duplicate';
  await page.clock.fastForward(3600);
  await expect.poll(()=>monitorReads).toBe(5);
  await expect(monitor.getByRole('status')).toContainText('Disconnected. Cue labels hidden.',{timeout:3500});
  await expect(monitor.getByRole('heading',{name:/^(Now|Next):/})).toHaveCount(0);
  for(const [bad,read] of [['same-version',6],['clock-regressed',7]] as const){
    mode=bad;
    await page.clock.fastForward(3600);
    await expect.poll(()=>monitorReads).toBe(read);
    await expect(monitor.getByRole('status')).toContainText('Disconnected. Cue labels hidden.',{timeout:3500});
    await expect(monitor.getByRole('heading',{name:/^(Now|Next):/})).toHaveCount(0);
  }
  mode='mismatch';
  await page.clock.fastForward(3600);
  await expect(monitor.getByRole('status')).toContainText('Disconnected. Cue labels hidden.');
  await expect(hold).toHaveCount(0);
  mode='legacy';
  await page.clock.fastForward(3600);
  await expect(hold).toHaveCount(0);
  await expect(monitor).toContainText('Hold details could not be verified. This cue remains held.');
  mode='changed-receipt';
  await page.clock.fastForward(3600);
  await expect.poll(()=>monitorReads).toBe(10);
  await expect(monitor.getByRole('status')).toContainText('Disconnected. Cue labels hidden.');
  await expect(hold).toHaveCount(0);
  mode='revoked';
  await page.clock.fastForward(3600);
  await expect(monitor.getByRole('status')).toContainText('No active cue or current monitor access');
  await expect(monitor.locator('time')).toHaveCount(0);
  await expect(monitor.getByRole('heading',{name:/^(Now|Next):/})).toHaveCount(0);
  await expect(recheck).toBeDisabled();
  await page.clock.fastForward(10_000);
  expect(monitorReads).toBe(11); // definitive denial stops polling
  expect(writes).toEqual([]);
  await monitor.getByRole('button',{name:'Close monitor',exact:true}).click();
  await expect(page.getByRole('region',{name:'Assigned run sheet',exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Fixture studio · 2027-12-05 at 09:00',exact:true})).toBeFocused();
});
