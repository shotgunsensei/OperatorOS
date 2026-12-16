import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('390px manager previews the next eligible stop only after its exact menu review stays current',async({page})=>{
  const origin='http://127.0.0.1:41960',tenant='synthetic-food-next-menu';
  const prefix='/api/modules/food-truck-ops/register';
  const station='station-one',from='2090-10-18',to='2090-10-21';
  const window={start:'2090-10-19T21:15:00.000Z',end:'2090-10-19T21:45:00.000Z'};
  const plan={date:'2090-10-19',localStart:'17:15',planRevision:3,timezone:'America/New_York',priorReviewMenuId:null,menu:null};
  const candidateMenuId='menu-one';
  const report={stationId:station,stationLabel:'Truck one',from,to,truncated:true,entries:[
    {...plan,stopId:'paused',title:'Paused earlier stop',status:'paused',window:null},
    {...plan,stopId:'sample',title:'Next eligible stop',status:'unreviewed',window,candidateMenuId},
    {...plan,stopId:'later',title:'Another eligible stop',status:'unreviewed',candidateMenuId:'menu-two',window:{start:'2090-10-20T21:15:00.000Z',end:'2090-10-20T21:45:00.000Z'}},
  ]};
  let reviewReads=0;
  const writes:string[]=[];
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Upcoming from './src/components/industry/FoodTruckUpcomingStopMenus';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Upcoming tenant={${JSON.stringify(tenant)}}/>);
  `},bundle:true,write:false,outfile:'food-upcoming-next-review.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',handler=>{
    const req=handler.request(),url=new URL(req.url());
    if(url.origin!==origin)return handler.abort();
    if(url.pathname==='/')return handler.fulfill({contentType:'text/html',body:'<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>'});
    if(req.method()!=='GET'){writes.push(req.method());return handler.abort();}
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===prefix+'/stations')return handler.fulfill({json:{stations:[{id:station,label:'Truck one',assignedToYou:true,activeDrawer:null}],nextCursor:null}});
    if(url.pathname===prefix+'/stations/'+station+'/upcoming-stop-menus'){
      expect(Object.fromEntries(url.searchParams)).toEqual({from,to});
      return handler.fulfill({json:report});
    }
    if(url.pathname===prefix+'/stops/sample/stations/'+station+'/pickup-plan/menu-review'){
      reviewReads++;
      return handler.fulfill({json:{status:'candidate',planRevision:reviewReads===1?4:3,windowStart:window.start,windowEnd:window.end,
        menu:{id:reviewReads===2?'menu-new':'menu-one',effectiveAt:window.start,items:[{name:'Fixture tacos',variants:['Regular']}]}}});
    }
    return handler.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:built.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  await page.getByText('Upcoming service menus',{exact:true}).click();
  const desk=page.getByRole('region',{name:'Upcoming service menus'});
  await desk.getByRole('button',{name:'Load stations for menu comparison'}).click();
  await desk.getByLabel('Menu comparison station').selectOption(station);
  await desk.getByLabel('First station-local service date').fill(from);
  await desk.getByLabel('Last station-local service date').fill(to);
  const compare=desk.getByRole('button',{name:'Compare station menus'});
  await compare.click();
  const next=desk.getByRole('button',{name:'Check next menu to review',exact:true});
  await expect(next).toBeVisible();
  await expect(desk.getByText(/Edition menu-one/)).toHaveCount(0);
  await next.click();
  await expect(desk.getByRole('alert')).toContainText('This stop changed before review. Compare station menus again.');
  await expect(desk.getByRole('region',{name:'Pickup menu review'})).toHaveCount(0);
  await expect(next).toHaveCount(0);
  await compare.click();
  await next.click();
  await expect(desk.getByRole('alert')).toContainText('This stop changed before review. Compare station menus again.',{timeout:2000});
  await expect(desk.getByRole('region',{name:'Pickup menu review'})).toHaveCount(0);
  await expect(next).toHaveCount(0);
  await compare.click();
  await next.click();
  const heading=desk.getByRole('heading',{name:'Pickup menu review',exact:true});
  await expect(heading).toBeFocused();
  const inline=desk.getByRole('region',{name:'Pickup menu review'});
  await expect(inline.getByText('Fixture tacos · Regular',{exact:true})).toBeVisible();
  await expect(inline.getByRole('checkbox')).not.toBeChecked();
  const later=desk.getByRole('article').filter({has:page.getByRole('heading',{name:'Another eligible stop',exact:true})});
  await expect(later).toHaveCount(1);
  await expect(later.getByRole('region',{name:'Pickup menu review'})).toHaveCount(0);
  expect(reviewReads).toBe(3);
  expect(writes).toEqual([]);
});
