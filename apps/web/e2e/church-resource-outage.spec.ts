import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone outage manager sees inherited approval unchanged and clear denial for a new overlapping request',async({page})=>{
  const origin='http://127.0.0.1:41907',tenant='church-outage-fixture';
  const path='/api/modules/church-ops/industry-operations';
  const base={tenantId:tenant,version:1,updatedAt:'2027-12-01T14:00:00Z'};
  const audit:unknown[]=[];
  const records:Array<Record<string,unknown>>=[
    {...base,id:'room',kind:'church_resource',status:'active',title:'Main hall',data:{code:'ROOM-01',category:'room',
      location:'Main campus',campusId:'campus',campusTimeZone:'America/New_York'}},
    {...base,id:'approved',kind:'resource_reservation',status:'approved',title:'Earlier approved event',
      data:{resourceId:'room',date:'2027-12-05',setupStart:'09:00',useStart:'09:15',useEnd:'10:00',resetEnd:'10:30'}},
  ];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Church from './src/components/industry/ChurchOperations';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenant)}} canWrite />);
  `},bundle:true,write:false,outfile:'church-resource-outage-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path&&route.request().method()==='GET')return route.fulfill({json:{records,nextCursor:null,capabilities:{manager:true}}});
    if(url.pathname===path&&route.request().method()==='POST'){
      const command=route.request().postDataJSON();audit.push(command);
      if(command.kind==='church_resource_outage'){
        const outage={...base,...command,id:'outage',data:{...command.data,conflictsAtCreate:'1',releasedEpoch:'',
          startEpoch:String(Date.parse('2027-12-05T15:15:00Z')),endEpoch:String(Date.parse('2027-12-05T17:00:00Z'))}};
        records.push(outage);return route.fulfill({status:201,json:outage});
      }
      return route.fulfill({status:409,json:{error:'This resource is out of service during setup, use or reset due to maintenance. Existing approvals were not changed.'}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church outage fixture script');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Rooms and equipment'}).click();
  await page.getByLabel('Reservation date',{exact:true}).fill('2027-12-05');
  await page.getByRole('button',{name:'Schedule temporary outage',exact:true}).click();
  const outage=page.getByRole('form',{name:'Schedule exact resource outage'});
  await outage.getByRole('combobox',{name:'Campus room or equipment',exact:true}).selectOption('room');
  await outage.getByLabel('Outage start time',{exact:true}).fill('10:15');
  await outage.getByLabel('Outage end time',{exact:true}).fill('12:00');
  await outage.getByRole('button',{name:'Record temporary outage',exact:true}).click();
  await expect(page.getByText('At creation, 1 existing approved booking(s) overlapped. They were not cancelled.',{exact:true})).toBeVisible();
  await expect(page.getByText('Approved booking intersects an outage. It stays approved until a manager explicitly changes it.',{exact:true})).toBeVisible();
  const request=page.getByRole('form',{name:'Request a resource'});
  await request.getByLabel('Booking title',{exact:true}).fill('Blocked booking');
  await request.getByRole('combobox',{name:'Room or equipment',exact:true}).selectOption('room');
  await request.getByLabel('Setup starts',{exact:true}).fill('10:30');
  await request.getByLabel('Use starts',{exact:true}).fill('10:45');
  await request.getByLabel('Use ends',{exact:true}).fill('11:30');
  await request.getByLabel('Reset ends',{exact:true}).fill('11:45');
  await request.getByRole('button',{name:'Send reservation for review',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('out of service during setup, use or reset due to maintenance');
  expect(audit).toHaveLength(2);
});
