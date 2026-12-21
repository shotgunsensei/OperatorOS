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
    {...plan,stopId:'done',title:'Verified café evening stop',status:'reviewed',window,menu:{id:'menu-reviewed',label:'Summer dinner',itemCount:4,reviewedAt:window.start}},
  ]};
  let reviewReads=0,reportReads=0,duplicateNext=true;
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
      const narrowed=reportReads===1;
      const expected=narrowed?{from:plan.date,to:plan.date}:{from,to};
      expect(Object.fromEntries(url.searchParams)).toEqual(expected);
      if(duplicateNext){
        duplicateNext=false;
        return handler.fulfill({json:{...report,entries:[report.entries[3],{...report.entries[3],planRevision:4}]}});
      }
      reportReads++;
      return handler.fulfill({json:narrowed?{...report,...expected,truncated:false,entries:report.entries.slice(0,2)}:report});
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
  await expect(desk.getByRole('alert')).toContainText('conflicting or unverified stop identities');
  await expect(desk.getByRole('article')).toHaveCount(0);
  await expect(desk.getByText('Reviewed menu covers the whole window.')).toHaveCount(0);
  expect(reviewReads).toBe(0);
  await compare.click();
  const next=desk.getByRole('button',{name:'Check next menu to review',exact:true});
  await expect(next).toBeVisible();
  const stop=desk.getByRole('article').filter({has:page.getByRole('heading',{name:'Next eligible stop',exact:true})});
  await stop.getByRole('button',{name:'Compare only '+plan.date,exact:true}).click({timeout:3000});
  await expect(desk.getByLabel('First station-local service date')).toHaveValue(plan.date);
  await expect(desk.getByLabel('Last station-local service date')).toHaveValue(plan.date);
  await expect(desk.getByRole('heading',{name:'Another eligible stop'})).toHaveCount(0);
  await expect(desk.getByRole('heading',{name:'Truck one',exact:true})).toBeFocused();
  await desk.getByRole('button',{name:'Restore previous menu date range',exact:true}).click();
  await expect(desk.getByLabel('First station-local service date')).toHaveValue(from);
  await expect(desk.getByLabel('Last station-local service date')).toHaveValue(to);
  await expect(desk.getByRole('heading',{name:'Another eligible stop'})).toBeVisible();
  await expect(desk.getByText(/Edition menu-one/)).toHaveCount(0);
  const filter=desk.getByLabel('Show stops');
  await expect(filter.locator('option')).toHaveText(['All loaded stops (4)','Ready to review (2)','Needs attention (1)','Already reviewed (1)']);
  await filter.selectOption('attention');
  await expect(desk.getByRole('heading',{name:'Paused earlier stop'})).toBeVisible();
  await expect(next).toHaveCount(0);
  await expect(desk.getByRole('heading',{name:'Next eligible stop'})).toHaveCount(0);
  await filter.selectOption('reviewed');
  await expect(desk.getByRole('heading',{name:'Verified café evening stop'})).toBeVisible();
  await expect(desk.getByRole('heading',{name:'Paused earlier stop'})).toHaveCount(0);
  const search=desk.getByRole('searchbox',{name:'Find a loaded stop or menu'});
  await search.fill('cafe summer');
  await expect(desk.getByRole('heading',{name:'Verified café evening stop'})).toBeVisible();
  await filter.selectOption('ready');
  await expect(desk.getByText('No loaded stops match this view.')).toBeVisible();
  await expect(next).toHaveCount(0);
  await desk.getByRole('button',{name:'Clear stop search'}).click();
  await expect(search).toBeFocused();
  await expect(next).toBeVisible();
  expect(reportReads).toBe(3);
  await desk.getByRole('button',{name:'Open menu review for Next eligible stop'}).click();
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
  await expect(stop.getByRole('button',{name:'Compare only '+plan.date,exact:true})).toBeDisabled();
  await filter.selectOption('attention');
  await expect(inline).toBeVisible();
  await expect(desk.getByText('Current review stays open while filtered.')).toBeVisible();
  await expect(desk.getByRole('heading',{name:'Another eligible stop',exact:true})).toHaveCount(0);
  await filter.selectOption('all');
  await search.fill('another');
  await expect(inline).toBeVisible();
  await expect(desk.getByText('Current review stays open while filtered.')).toBeVisible();
  await expect(next).toHaveCount(0);
  const later=desk.getByRole('article').filter({has:page.getByRole('heading',{name:'Another eligible stop',exact:true})});
  await expect(later).toHaveCount(1);
  await expect(later.getByRole('region',{name:'Pickup menu review'})).toHaveCount(0);
  expect(reviewReads).toBe(3);
  expect(reportReads).toBe(5);
  expect(writes).toEqual([]);
});
