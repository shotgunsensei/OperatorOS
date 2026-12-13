import {expect,test,type Page} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const {build}=req('esbuild') as typeof import('esbuild');
let bundle:string;
test.beforeAll(async()=>{
  const result=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {PetParentPilotEntry} from './src/components/industry/PetParentPilotEntry';
    createRoot(document.getElementById('root')).render(<PetParentPilotEntry syntheticBookingRequests={location.search==='?booking=1'}/>);
  `},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],bundle:true,write:false,outfile:'pet-parent-pilot-fixture.js',
    format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  bundle=result.outputFiles.find(item=>item.path.endsWith('.js'))!.text;
});
const safe={pet:'Synthetic Moss',date:'2027-02-10',outcome:'as_planned',summary:'We practiced a calm wait.'};
async function open(page:Page,state:{admitted:boolean;revoked:boolean;badShape?:boolean}){
  const requests:string[]=[];
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.hostname!=='daily.invalid')return route.abort();
    if(url.pathname==='/pilot')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    const action=url.pathname.replace('/api/pet-parent-pilot/','');
    requests.push(route.request().method()+' '+url.pathname+url.search);
    expect(url.search).toBe('');
    expect(route.request().headers()['x-tenant-id']).toBeUndefined();
    if(state.revoked)return route.fulfill({status:404,json:{error:'Not found'}});
    if(action==='access')return route.fulfill({json:{stage:state.admitted?'ready':'consent_required'}});
    if(action==='admit'){
      expect(route.request().method()).toBe('POST');
      expect(route.request().postDataJSON()).toEqual({consent:'read_one_released_visit_v1'});
      state.admitted=true;
      return route.fulfill({json:{stage:'ready'}});
    }
    if(action==='report'&&state.admitted)return route.fulfill({json:{report:state.badShape?{...safe,privateId:'synthetic-hidden'}:safe}});
    return route.fulfill({status:404,json:{error:'Not found'}});
  });
  await page.goto('http://daily.invalid/pilot');await page.addScriptTag({content:bundle});
  return requests;
}

test('Pet parent gives explicit in-app consent then sees one report and loses it on revocation',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const state={admitted:false,revoked:false};
  const requests=await open(page,state);
  const desk=page.getByRole('region',{name:'Private pet report pilot'});
  await expect(desk.getByRole('button',{name:'Accept and continue'})).toBeDisabled();
  await expect(desk.getByRole('article',{name:'Released pet visit'})).toHaveCount(0);
  expect(requests).toEqual(['GET /api/pet-parent-pilot/access']);
  await desk.getByRole('checkbox',{name:/agree to open the single/}).check();
  await desk.getByRole('button',{name:'Accept and continue'}).click();
  await expect(desk.getByRole('article',{name:'Released pet visit'})).toHaveCount(0);
  await desk.getByRole('button',{name:'Read released visit'}).click();
  const report=desk.getByRole('article',{name:'Released pet visit'});
  await expect(report.getByText('Synthetic Moss',{exact:true})).toBeVisible();
  await expect(report.getByText(safe.summary,{exact:true})).toBeVisible();
  await expect(desk.getByRole('link')).toHaveCount(0);
  expect(await desk.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  state.revoked=true;
  await desk.getByRole('button',{name:'Check access again'}).click();
  await expect(desk.getByText(/no current access/)).toBeVisible();
  await expect(report).toHaveCount(0);
  expect(requests).toEqual(['GET /api/pet-parent-pilot/access','POST /api/pet-parent-pilot/admit',
    'GET /api/pet-parent-pilot/report','GET /api/pet-parent-pilot/access']);
  expect(await page.evaluate(()=>[localStorage.length,sessionStorage.length])).toEqual([0,0]);
});

test('Pet parent pilot fails closed if the released response includes unexpected fields',async({page})=>{
  const requests=await open(page,{admitted:true,revoked:false,badShape:true});
  await page.getByRole('button',{name:'Read released visit'}).click();
  await expect(page.getByText(/no current access/)).toBeVisible();
  await expect(page.getByText(/Synthetic Moss|synthetic-hidden/)).toHaveCount(0);
  expect(requests).toEqual(['GET /api/pet-parent-pilot/access','GET /api/pet-parent-pilot/report']);
});


test('Pet parent requests one released appointment change explicitly without moving the booking',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const preferredDate='2027-04-11';
  let saved=false, revoked=false;
  const attempts:unknown[]=[];
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.hostname!=='daily.invalid')return route.abort();
    if(url.pathname==='/pilot')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    expect(route.request().headers()['x-tenant-id']).toBeUndefined();
    if(revoked)return route.fulfill({status:404,json:{error:'Not found'}});
    if(url.pathname.endsWith('/access'))return route.fulfill({json:{stage:'ready'}});
    if(!url.pathname.endsWith('/booking-request'))return route.abort();
    expect(url.search).toBe('');
    if(route.request().method()==='POST'){
      attempts.push(route.request().postDataJSON());
      saved=true;
      return route.fulfill({status:201,json:{state:'pending'}});
    }
    return route.fulfill({json:{appointment:{pet:'Synthetic Moss',date:'2027-04-09',localTime:'10:00'},
      request:saved?{state:'pending',preferredDate,window:'afternoon'}:null}});
  });
  await page.goto('http://daily.invalid/pilot?booking=1');
  await page.addScriptTag({content:bundle});
  const desk=page.getByRole('region',{name:'Private alternate time request'});
  await desk.getByRole('button',{name:'Check released appointment'}).click();
  const appointment=desk.getByRole('article',{name:'Released booked appointment'});
  await expect(appointment.getByText('Synthetic Moss · 2027-04-09 at 10:00 local time')).toBeVisible();
  await appointment.getByLabel('Preferred date').fill(preferredDate);
  await appointment.getByLabel('Preferred time window').selectOption('afternoon');
  await appointment.getByRole('button',{name:'Record request'}).click();
  expect(attempts).toHaveLength(0);
  await appointment.getByRole('checkbox').check();
  await appointment.getByRole('button',{name:'Record request'}).click();
  await expect(appointment.getByRole('status')).toContainText('Original booking unchanged');
  expect(attempts).toEqual([{consent:'request_alternate_time_v1',preferredDate,window:'afternoon'}]);
  expect(await desk.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  revoked=true;
  await desk.getByRole('button',{name:'Check released appointment'}).click();
  await expect(desk.getByRole('status')).toContainText('No appointment request access');
  await expect(appointment).toHaveCount(0);
  expect(await page.evaluate(()=>[localStorage.length,sessionStorage.length])).toEqual([0,0]);
});
