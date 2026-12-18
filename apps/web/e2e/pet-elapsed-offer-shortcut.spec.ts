import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone class desk keeps offer review separate and reserves the exact same-named pet',async({page})=>{
  const origin='http://127.0.0.1:41992',tenant='synthetic-pet-class',api='/api/modules/pet-service-manager/industry-operations';
  const base={tenantId:tenant,version:1,updatedAt:'2027-01-01'};
  const c=(id:string)=>({...base,id,title:id,kind:'group_class',status:'open',data:{classLabel:id,date:'2099-12-05',startTime:'10:00',duration:45,capacity:3}});
  const w=(id:string,classId:string,offerExpiresAt:string)=>({...base,id,title:id,kind:'class_waitlist',status:'offered',
    data:{classId,petId:'pet-'+id,offerExpiresAt,queuePosition:1}});
  const records=[c('Selected class'),c('Other class'),c('Intake class'),
    ...['first','second'].map(mark=>({...base,id:'unresolved-'+mark,title:'Unresolved name',kind:'pet_profile',status:'active',data:{species:'Dog'}})),
    ...['Oak','Pine'].flatMap(household=>[
      {...base,id:'household-'+household,title:household+' household',kind:'household',status:'active',data:{}},
      {...base,id:'dog-'+household,title:'Shared name',kind:'pet_profile',status:'active',data:{species:'Dog',householdId:'household-'+household}},
    ]),
    w('elapsed','Selected class','2000-12-05T10:00:00.000Z'),
    w('elapsed-two','Selected class','2000-12-05T10:15:00.000Z'),
    w('malformed','Selected class','2000-12-05'),
    w('live','Selected class','2027-01-01T00:00:10.000Z'),
    w('other','Other class','2000-12-05T10:00:00.000Z'),
    ...['elapsed','elapsed-two','malformed','live','other'].map(id=>({...base,id:'pet-'+id,title:'Synthetic '+id,kind:'pet_profile',status:'active',data:{species:'Dog'}})),
  ];
  let manager=true;const writes:unknown[]=[];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Pet from './src/components/industry/PetServiceOperations';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Pet tenantId={${JSON.stringify(tenant)}} canWrite/>);
  `},bundle:true,write:false,outfile:'pet-focus.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(req.method()!=='GET'){writes.push(req.postDataJSON());return route.abort();}
    if(url.pathname===api)return route.fulfill({json:{records,nextCursor:null,capabilities:{manager}}});
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.clock.install({time:new Date('2027-01-01T00:00:00.000Z')});
  await page.clock.pauseAt(new Date('2027-01-01T00:00:01.000Z'));
  await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  const card=page.getByRole('article',{name:'Selected class',exact:true});
  const other=page.getByRole('article',{name:'Other class',exact:true});
  await expect(card.getByRole('button',{name:/Review elapsed offer/})).toHaveCount(2);
  const exact=card.getByRole('button',{name:'Review elapsed offer for Synthetic elapsed',exact:true});
  await expect(exact).toBeVisible();
  await expect(card.getByRole('button',{name:'Review elapsed offer for Synthetic elapsed-two',exact:true})).toBeVisible();
  await page.evaluate(()=>localStorage.setItem('activeTenantId','no-longer-active'));
  await exact.click();
  await expect(card.getByRole('group',{name:'Waitlist offer for Synthetic elapsed',exact:true})).toHaveCount(0);
  await page.evaluate(value=>localStorage.setItem('activeTenantId',value),tenant);
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await exact.click();
  const target=card.getByRole('group',{name:'Waitlist offer for Synthetic elapsed',exact:true});
  await expect(target).toBeFocused();
  await expect(target).toContainText('Offer elapsed · not booked');
  await expect(other.getByRole('region',{name:'Class waitlist'})).toHaveCount(0);
  await expect(card.getByText('Synthetic live', {exact:false})).toBeVisible();
  const live=card.getByRole('group',{name:'Waitlist offer for Synthetic live',exact:true});
  await expect(card.getByText(/2 seat\(s\) available/)).toBeVisible();
  await expect(card.getByText(/0 waiting · 1 live offer hold\(s\)/)).toBeVisible();
  await expect(live.getByRole('button',{name:'Record acceptance'})).toBeVisible();
  await page.clock.runFor(9_000);
  await expect(card.getByText(/3 seat\(s\) available/)).toBeVisible();
  await expect(card.getByText(/0 waiting · 0 live offer hold\(s\)/)).toBeVisible();
  await expect(live.getByRole('button',{name:'Record acceptance'})).toHaveCount(0);
  await expect(live).toContainText('Offer elapsed · not booked');
  expect(writes).toHaveLength(0);
  const intake=page.getByRole('article',{name:'Intake class',exact:true});
  await intake.getByRole('button',{name:'Show class roster'}).click();
  const picker=intake.getByLabel('Pet for class');
  await expect(picker.getByRole('option',{name:'Shared name · Oak household',exact:true})).toHaveCount(1);
  await expect(picker.getByRole('option',{name:'Shared name · Pine household',exact:true})).toHaveCount(1);
  await expect(picker.getByRole('option',{name:'Synthetic live',exact:true})).toHaveCount(1);
  const unresolved=picker.getByRole('option',{name:'Unresolved name · Confirm household first',exact:true});
  await expect(unresolved).toHaveCount(2);
  await expect(unresolved.first()).toHaveJSProperty('disabled',true);
  await expect(unresolved.last()).toHaveJSProperty('disabled',true);
  await picker.selectOption({label:'Shared name · Pine household'});
  await intake.getByRole('button',{name:'Reserve seat'}).click();
  await expect.poll(()=>writes).toEqual([expect.objectContaining({
    kind:'class_enrollment',status:'reserved',data:{classId:'Intake class',petId:'dog-Pine'},
  })]);
  writes.length=0;
  manager=false;
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(page.getByRole('button',{name:/Review elapsed offer/})).toHaveCount(0);
  expect(writes).toHaveLength(0);
});
