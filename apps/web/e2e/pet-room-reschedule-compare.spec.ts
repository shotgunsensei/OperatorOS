import { test,expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname,resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const origin='http://127.0.0.1:47849';
const tenant='synthetic-property';
test('390px Pet manager compares two exact rooms without changing the reschedule draft',async({page})=>{
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
  import {createRoot} from 'react-dom/client';
  import {PetRescheduleRoomCheck} from './src/components/industry/PetRescheduleRoomCheck';
  createRoot(document.getElementById('root')).render(<form aria-label="Reschedule visit">
   <label>Date<input name="date" type="date" defaultValue="2027-06-10"/></label>
   <label>Time<input name="start" type="time" defaultValue="10:00"/></label>
   <label>Minutes<input name="duration" type="number" defaultValue="30"/></label>
   <label>Move visit to room<select name="roomReplacement"><option value="">Keep current location</option><option value="out">Outdoor</option></select></label>
   <PetRescheduleRoomCheck tenantId={${JSON.stringify(tenant)}} id="visit-1" version={3} currentRoom="in" ready
    alternatives={[{id:'in',label:'Indoor'},{id:'out',label:'Outdoor'}]}/>
  </form>);
 `},bundle:true,write:false,outfile:'pet-room-compare.js',format:'iife',platform:'browser',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const calls:Array<{room:string|null;time:string|null}>=[],writes:string[]=[];
 await page.setViewportSize({width:390,height:844});
 await page.addInitScript(value=>localStorage.setItem('activeTenantId',value),tenant);
 await page.route(origin+'/**',route=>{
  const request=route.request(),u=new URL(request.url()),q=u.searchParams;
  if(request.method()!=='GET'){writes.push(request.method());return route.abort();}
  if(u.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  if(!u.pathname.endsWith('/reschedule-room-check'))return route.fulfill({status:404});
  expect(request.headers()['x-tenant-id']).toBe(tenant);
  expect(q.get('visitId')).toBe('visit-1');expect(q.get('expectedVersion')).toBe('3');
  expect(q.get('date')).toBe('2027-06-10');expect(q.get('duration')).toBe('30');
  const room=q.get('roomId'),time=q.get('startTime');calls.push({room,time});
  return route.fulfill({json:{visitId:'visit-1',expectedVersion:3,roomId:room==='out'&&time==='11:00'?'wrong-room':room,
   date:'2027-06-10',startTime:time,duration:30,state:room==='in'?'at_capacity':'fits_recorded_capacity'}});
 });
 await page.goto(origin+'/fixture');
 await page.addScriptTag({content:built.outputFiles[0].text});
 const form=page.getByRole('form',{name:'Reschedule visit'});
 const room=form.getByLabel('Move visit to room'),other=form.getByLabel('Compare with another managed room (optional)');
 const check=form.getByRole('button',{name:'Check selected room capacity'});
 await other.selectOption('out');await check.click();
 const status=form.getByRole('status');
 await expect(status.getByText('Selected room: Indoor',{exact:true})).toBeVisible();
 await expect(status.getByText('Alternative room: Outdoor',{exact:true})).toBeVisible();
 await expect(status).toContainText('at recorded capacity');
 await expect(status).toContainText('fits recorded capacity');
 await expect(room).toHaveValue('');
 await form.getByLabel('Time',{exact:true}).fill('11:00');
 await expect(status).toHaveCount(0);
 await check.click();
 await expect(status).toContainText('could not be verified');
 await expect(status).not.toContainText('fits recorded capacity');
 await expect(room).toHaveValue('');
 expect(calls.map(x=>x.room+':'+x.time).sort()).toEqual(['in:10:00','in:11:00','out:10:00','out:11:00']);
 await other.selectOption('in');await check.click();
 await expect(status).toContainText('Choose a different');
 expect(calls).toHaveLength(4);expect(writes).toEqual([]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
