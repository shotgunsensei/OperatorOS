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
