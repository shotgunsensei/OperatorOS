import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test('390px Food Truck manager repeats a pickup window without saving until review',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const tenant='synthetic-tenant',origin='http://127.0.0.1:47882';
  const stop={date:'2027-08-08',startTime:'11:00',version:2,status:'scheduled'};
  const writes:unknown[]=[];
  let reads=0;
  const commandPaths:string[]=[];
  const bundle=await build({stdin:{resolveDir:resolve(import.meta.dirname,'../src/components/industry'),loader:'tsx',contents:`
    import { createRoot } from 'react-dom/client';
    import FoodTruckPickupCapacity from './FoodTruckPickupCapacity';
    createRoot(document.getElementById('root')!).render(<FoodTruckPickupCapacity tenant="${tenant}" stop="synthetic-stop" canManage/>);
  `},tsconfig:resolve(import.meta.dirname,'../tsconfig.json'),bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',
  outdir:resolve(import.meta.dirname,'.virtual-food-pickup'),define:{'process.env.NODE_ENV':'"production"','process.env':'{}'}});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'))?.text;
  if(!js)throw Error('Pickup fixture was not bundled');
  await context.addInitScript(value=>localStorage.setItem('activeTenantId',value),tenant);
  await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:
      '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script src="/fixture.js"></script>'});
    if(url.pathname==='/fixture.js')return route.fulfill({contentType:'application/javascript',body:js});
    const prefix='/api/modules/food-truck-ops/register';
    if(!url.pathname.startsWith(prefix))return route.abort();
    expect(request.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===prefix+'/stations')return route.fulfill({json:{stations:[{id:'sample',label:'Synthetic window'}],nextCursor:null}});
    const path=prefix+'/stops/synthetic-stop/stations/sample/pickup-plan';
    if(url.pathname===path&&request.method()==='GET'){
      reads++;
      if(writes.length<2)return route.fulfill({json:{status:'unplanned',stop,revision:0,plan:null}});
      return route.fulfill({json:{status:'reviewed',stop,revision:1,plan:{revision:1,stopVersion:2,date:stop.date,
        timezone:'America/New_York',paused:false,reviewedAt:'2027-08-08T10:00:00Z',
        slots:[{start:'11:30',end:'12:00',limit:12},{start:'12:00',end:'12:30',limit:reads===2?9:8}]}}});
    }
    if(url.pathname.startsWith(path+'/')&&request.method()==='PUT'){
      commandPaths.push(url.pathname);
      writes.push(request.postDataJSON());return route.fulfill({status:writes.length===1?201:200,json:{revision:writes.length===1?4:1}});
    }
    return route.fulfill({status:404,json:{error:'Unexpected fixture request'}});
  });
  await page.goto(origin);
  await page.getByText('Private pickup slot plan',{exact:true}).click();
  await page.getByRole('button',{name:'Load pickup stations'}).click();
  await page.getByLabel('Pickup planning station').selectOption('sample');
  await page.getByRole('button',{name:'View pickup plan'}).click();
  const form=page.getByRole('form',{name:'Review pickup slot plan'});
  const first=form.getByRole('group',{name:'Pickup window 1',exact:true});
  const second=form.getByRole('group',{name:'Pickup window 2',exact:true});
  const repeat=form.getByRole('button',{name:'Repeat last window duration and limit'});
  await first.getByLabel('From (local)').fill('23:10');
  await first.getByLabel('To (local)').fill('23:50');
  await first.getByLabel('Planned pickup limit').fill('12');
  await repeat.click({timeout:5000});
  await expect(page.getByRole('alert')).toContainText('same day');
  await expect(second).toHaveCount(0);
  await first.getByLabel('From (local)').fill('11:30');
  await first.getByLabel('To (local)').fill('12:00');
  await repeat.click();
  await expect(first.getByLabel('From (local)')).toHaveValue('11:30');
  await expect(second.getByLabel('From (local)')).toHaveValue('12:00');
  await expect(second.getByLabel('To (local)')).toHaveValue('12:30');
  await expect(second.getByLabel('Planned pickup limit')).toHaveValue('12');
  expect(await form.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await second.getByLabel('Planned pickup limit').fill('8');
  await repeat.click();
  const third=form.getByRole('group',{name:'Pickup window 3',exact:true});
  await third.getByLabel('From (local)').fill('12:38');
  await third.getByLabel('To (local)').fill('13:09');
  await third.getByLabel('Planned pickup limit').fill('17');
  await second.getByRole('button',{name:'Remove pickup window 2'}).click();
  await expect(third).toHaveCount(0);
  await expect(first.getByLabel('From (local)')).toHaveValue('11:30');
  await expect(second.getByLabel('From (local)')).toHaveValue('12:38');
  await expect(second.getByLabel('To (local)')).toHaveValue('13:09');
  await expect(second.getByLabel('Planned pickup limit')).toHaveValue('17');
  await expect(second.getByLabel('From (local)')).toBeFocused();
  await second.getByLabel('From (local)').fill('12:00');
  await second.getByLabel('To (local)').fill('12:30');
  await second.getByLabel('Planned pickup limit').fill('8');
  expect(reads).toBe(1);
  expect(writes).toEqual([]);
  await form.getByLabel('Station time zone').fill('America/New_York');
  await form.getByLabel('I reviewed this stop date, time zone, and planned limits.').check();
  const save=form.getByRole('button',{name:'Save reviewed pickup plan'});
  await second.getByLabel('From (local)').fill('11:50');
  await save.click();
  await expect(page.getByRole('alert')).toContainText('Pickup windows 1 and 2 overlap',{timeout:2000});
  await expect(second.getByLabel('From (local)')).toBeFocused();
  expect(writes).toEqual([]);
  await second.getByLabel('From (local)').fill('12:00');
  await first.getByLabel('From (local)').fill('10:50');
  await save.click();
  await expect(page.getByRole('alert')).toContainText('Pickup window 1 starts before the stop opens');
  await expect(first.getByLabel('From (local)')).toBeFocused();
  expect(writes).toEqual([]);
  await first.getByLabel('From (local)').fill('11:30');
  await save.click();
  await expect(page.getByRole('alert')).toContainText('Saved pickup revision did not match');
  await expect(second.getByLabel('Planned pickup limit')).toHaveValue('8');
  expect(reads).toBe(1);
  await page.getByRole('button',{name:'Retry original pickup plan review'}).click();
  await expect(page.getByRole('alert')).toContainText('Current pickup plan did not match');
  await expect(second.getByLabel('Planned pickup limit')).toHaveValue('8');
  await expect(page.getByText('12:00–12:30 · Planned limit 9')).toHaveCount(0);
  expect(commandPaths).toHaveLength(2);
  expect(commandPaths[0]).toBe(commandPaths[1]);
  expect(writes[0]).toEqual({stopVersion:2,date:stop.date,baseRevision:0,timezone:'America/New_York',paused:false,reviewed:true,slots:[
    {start:'11:30',end:'12:00',limit:12},{start:'12:00',end:'12:30',limit:8}]});
  expect(writes[1]).toEqual(writes[0]);
  await page.getByRole('button',{name:'Check saved pickup plan without resubmitting'}).click();
  await expect(page.getByText('12:00–12:30 · Planned limit 8')).toBeVisible();
  await expect(page.getByRole('button',{name:'Retry original pickup plan review'})).toHaveCount(0);
  expect(writes).toHaveLength(2);
  expect(reads).toBe(3);
});
