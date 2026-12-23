import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone Church coverage disables genuinely overlapping campus volunteers but allows a boundary handoff',async({page})=>{
  const tenantId='fictional-duration-church',origin='http://church-duration.invalid';
  const path='/api/modules/church-ops/industry-operations';
  const base={tenantId,version:1,updatedAt:'2026-12-12T15:00:00Z'};
  let records:Array<Record<string,unknown>>=[
    {...base,id:'east',kind:'church_campus',status:'active',title:'East',data:{timeZone:'America/New_York'}},
    {...base,id:'central',kind:'church_campus',status:'active',title:'Central',data:{timeZone:'America/Chicago'}},
    {...base,id:'service',kind:'service',status:'planned',title:'East morning',data:{date:'2027-01-17',time:'10:00',location:'East',handoff:'',durationMinutes:'60',recurringCampusId:'east'}},
    {...base,id:'other-service',kind:'service',status:'planned',title:'Central overlapping',data:{date:'2027-01-17',time:'09:30',location:'Central',handoff:'',durationMinutes:'30',recurringCampusId:'central'}},
    {...base,id:'adjacent-service',kind:'service',status:'planned',title:'Central adjacent',data:{date:'2027-01-17',time:'10:00',location:'Central',handoff:'',durationMinutes:'30',recurringCampusId:'central'}},
    {...base,id:'conflicted-service',kind:'service',status:'planned',title:'East confirmed overlap',data:{date:'2027-01-17',time:'10:15',location:'East',handoff:'',durationMinutes:'30',recurringCampusId:'east'}},
    {...base,id:'qualified-service',kind:'service',status:'planned',title:'East qualification review',data:{date:'2027-01-18',time:'10:00',location:'East',handoff:'',durationMinutes:'60',recurringCampusId:'east'}},
    {...base,id:'conflicted-confirmed',kind:'coverage',status:'confirmed',title:'East team',data:{serviceId:'conflicted-service',assignment:'Taylor Example',volunteerId:'one',handoff:''}},
    {...base,id:'expired-confirmed',kind:'coverage',status:'confirmed',title:'Audio desk',data:{serviceId:'qualified-service',assignment:'Riley Example',volunteerId:'two',handoff:'',qualificationCode:'AUDIO-DESK'}},
    {...base,id:'missing-service',kind:'service',status:'planned',title:'East inactive roster',data:{date:'2027-01-19',time:'10:00',location:'East',handoff:'',durationMinutes:'60',recurringCampusId:'east'}},
    {...base,id:'inactive-slot',kind:'coverage',status:'confirmed',title:'Door team',data:{serviceId:'missing-service',assignment:'Former volunteer',volunteerId:'inactive',handoff:''}},
    {...base,id:'inactive',kind:'volunteer',status:'inactive',title:'Former volunteer',data:{team:'Hospitality',roleNotes:''}},
    {...base,id:'expired-proof',kind:'volunteer_qualification',status:'verified',title:'Prior qualification',data:{volunteerId:'two',code:'AUDIO-DESK',from:'2027-01-01',through:'2027-01-17'}},
    {...base,id:'one',kind:'volunteer',status:'active',title:'Taylor Example',data:{team:'Hospitality',roleNotes:''}},
    {...base,id:'two',kind:'volunteer',status:'active',title:'Riley Example',data:{team:'Hospitality',roleNotes:''}},
    {...base,id:'slot',kind:'coverage',status:'open',title:'Greeter',data:{serviceId:'service',assignment:'',volunteerId:'',handoff:''}},
    {...base,id:'overlap-slot',kind:'coverage',status:'confirmed',title:'Central team',data:{serviceId:'other-service',assignment:'Taylor Example',volunteerId:'one',handoff:''}},
    {...base,id:'adjacent-slot',kind:'coverage',status:'confirmed',title:'Later Central team',data:{serviceId:'adjacent-service',assignment:'Riley Example',volunteerId:'two',handoff:''}},
  ];
  const commands:unknown[]=[];
  const result=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Church from './src/components/industry/ChurchOperations';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenantId)});
    createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenantId)}} canWrite />);
  `},bundle:true,write:false,outfile:'church-duration.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    const method=route.request().method();
    if(url.pathname===path&&method==='GET')return route.fulfill({json:{records,nextCursor:null,capabilities:{manager:true}}});
    if(url.pathname===path&&method==='POST'){
      const command=route.request().postDataJSON();commands.push(command);
      const record={...base,...command,id:'block'};records.push(record);return route.fulfill({json:record});
    }
    if(url.pathname.startsWith(path+'/')&&method==='PATCH'){
      const command=route.request().postDataJSON();commands.push(command);
      const id=url.pathname.split('/').at(-1);
      const record={...records.find(row=>row.id===id),...command,id,version:2};
      records=records.map(row=>row.id===id?record:row);return route.fulfill({json:record});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  const js=result.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church fixture script');
  await page.addScriptTag({content:js.text});
  const schedule=page.getByRole('region',{name:'Service schedule'});
  await page.getByLabel('Show services').selectOption('attention');
  await expect(schedule.getByRole('button',{name:/East confirmed overlap/})).toBeVisible({timeout:2000});
  await expect(schedule.getByRole('button',{name:/East qualification review/})).toBeVisible();
  await expect(schedule.getByRole('button',{name:/Central adjacent/})).toHaveCount(0);
  await expect(schedule.locator('article').filter({hasText:'East confirmed overlap'})).toContainText('1 assignment needs review');
  await expect(schedule.locator('article').filter({hasText:'East qualification review'})).toContainText('1 assignment needs review');
  await page.getByRole('button',{name:/East qualification review/}).click();
  await expect(page.getByRole('region',{name:'Coverage and handoff'})).toContainText('Coverage still needed');
  await expect(page.getByText('This existing assignment needs qualification review.',{exact:false})).toBeVisible();
  await expect(schedule.getByRole('button',{name:/East inactive roster/})).toBeVisible();
  await page.getByRole('button',{name:/East inactive roster/}).click();
  await expect(page.getByText('Current active roster assignment could not be verified.',{exact:false})).toBeVisible();
  const roleList=page.getByRole('group',{name:'Coverage role worklist'});
  await roleList.getByRole('button',{name:'Needs attention (1)',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Door team',exact:true})).toBeVisible();
  expect(commands).toEqual([]);
  await page.getByRole('button',{name:/10:00.*East morning/}).click();
  const choose=page.getByLabel('Assign Greeter');
  await expect(choose.locator('option[value="one"]')).toHaveJSProperty('disabled',true);
  await expect(choose.locator('option[value="one"]')).toContainText('during this staffing window');
  await expect(choose.locator('option[value="two"]')).toHaveJSProperty('disabled',false);
  await expect(page.getByText('60 minute staffing window',{exact:true})).toBeVisible();
  await choose.selectOption('two');
  await page.getByRole('button',{name:'Assign role',exact:true}).click();
  await expect(page.getByText('Awaiting confirmation · Riley Example')).toBeVisible();
  expect(commands).toEqual([{expectedVersion:1,status:'assigned',
    data:{serviceId:'service',assignment:'Riley Example',volunteerId:'two',handoff:''}}]);
});

test('390px run-of-show advances only from exact saved cue or a fresh read of the recorded run sheet',async({page})=>{
 const tenantId='fixture-church-run',origin='http://church-run.invalid',path='/api/modules/church-ops/industry-operations';
 const base={tenantId,version:1,updatedAt:'2027-01-17T15:00:00Z'};
 const service={...base,id:'service',kind:'service',status:'planned',title:'Morning service',data:{date:'2027-01-17',time:'10:00',location:'East',handoff:'',durationMinutes:'60'}};
 const cue=(id:string,title:string,time:string)=>({...base,id,kind:'service_cue',status:'waiting',title,data:{serviceId:'service',time,owner:'Fixture lead',instruction:'Review '+title}});
 const first=cue('cue-a','Welcome','10:00'),second=cue('cue-b','Music','10:05');
 let records=[service,first,second],writes=0;
 const result=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
   import React from 'react';import {createRoot} from 'react-dom/client';
   import Church from './src/components/industry/ChurchOperations';
   localStorage.setItem('activeTenantId',${JSON.stringify(tenantId)});
   createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenantId)}} canWrite/>);
 `},bundle:true,write:false,outfile:'church-run-cue.js',format:'iife',platform:'browser',jsx:'automatic',
   define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
   alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 await page.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  if(url.pathname===path&&request.method()==='GET')return route.fulfill({json:{records,capabilities:{manager:true},nextCursor:null}});
  if(url.pathname.startsWith(path+'/cue-')&&request.method()==='PATCH'){
   expect(request.headers()['x-tenant-id']).toBe(tenantId);
   const id=url.pathname.split('/').at(-1),current=records.find(row=>row.id===id)!;
   const command=request.postDataJSON();writes++;
   expect(command).toEqual({expectedVersion:current.version,status:writes===3?'waiting':'done'});
   const saved={...current,version:current.version+1,status:command.status};
   records=records.map(row=>row.id===id?saved:row);
   return route.fulfill({json:writes===1?{...saved,data:{...saved.data,owner:'Wrong lead'}}:saved});
  }
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);
 await page.addScriptTag({content:result.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
 const run=page.getByRole('region',{name:'Day-of run of show'});
 await expect(run.getByText('Now: Welcome')).toBeVisible();
 await run.getByRole('button',{name:'Complete current cue'}).click();
 await expect(page.getByRole('alert').filter({hasText:'The exact saved record could not be verified'})).toBeVisible();
 await expect(run.getByText('Refresh the service plan before acting on these cues.')).toBeVisible();
 await expect(run.getByRole('button',{name:'Complete current cue'})).toBeDisabled();
 expect(writes).toBe(1);
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(run.getByText('Now: Music')).toBeVisible();
 await run.getByRole('button',{name:'Complete current cue'}).click();
 await expect(run.getByText('All scheduled cues are complete.')).toBeVisible();
 expect(writes).toBe(2);
 await page.getByText('Service-day cue sheet (2/2 done)',{exact:true}).click();
 const welcome=page.getByRole('listitem').filter({hasText:'10:00 · Welcome'});
 await welcome.getByRole('button',{name:'Reopen cue'}).click();
 await expect(run.getByText('Now: Welcome')).toBeVisible();
 expect(writes).toBe(3);
});
