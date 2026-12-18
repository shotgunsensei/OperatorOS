import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test('Phone eligibility scan withholds wrong-window, out-of-window and duplicate appointments',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42087',tenant='pet-window-fixture';
  const start='2028-02-26',through='2028-03-03'; // crosses February 29
  const root='/api/modules/pet-service-manager/industry-operations/eligibility-desk';
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {PetEligibilityDesk} from './src/components/industry/PetEligibilityDesk';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    const store={canManage:true,records:[],create:()=>{throw Error('No writes in this fixture')},reload:()=>{}};
    createRoot(document.getElementById('root')!).render(<PetEligibilityDesk tenantId={${JSON.stringify(tenant)}} defaultDay={${JSON.stringify(start)}} store={store} canWrite={true} ready={true}/>);
  `},bundle:true,write:false,outfile:'pet-window-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  let phase='valid',requests=0;
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(url.pathname).toBe(root);
    expect(Object.fromEntries(url.searchParams)).toEqual({start,days:'7'});
    expect(request.method()).toBe('GET');expect(request.headers()['x-tenant-id']).toBe(tenant);
    requests++;
    const row={visitId:'exact',visitVersion:2,pet:'Synthetic Moss',date:'2028-02-29',localTime:'10:00',
      code:'expiring_after_visit',validThrough:through,proof:'a'.repeat(64),reviewed:null};
    const wrong={...row,pet:'Synthetic unrelated appointment'};
    const items=phase==='valid'?[row]:phase==='outside'?[{...wrong,date:'2028-03-04'}]:
      phase==='duplicate'?[row,{...wrong}]:[wrong];
    return route.fulfill({json:{start,through:phase==='wrong-range'?'2028-03-04':through,complete:true,items}});
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:code.outputFiles[0].text});
  const desk=page.getByRole('region',{name:'Private service eligibility queue'});
  const scan=desk.getByRole('button',{name:'Scan booked visits'});
  await scan.click();
  await expect(desk.getByRole('article',{name:'Synthetic Moss eligibility'})).toBeVisible();
  for(const issue of ['wrong-range','outside','duplicate']){
    phase=issue;await scan.click();
    await expect(desk.getByRole('alert')).toContainText('Could not verify results for the selected dates.');
    await expect(desk.getByText('Synthetic unrelated appointment',{exact:false})).toHaveCount(0);
    await expect(desk.getByRole('button',{name:'Record review'})).toHaveCount(0);
  }
  phase='valid';await scan.click();
  await expect(desk.getByRole('article',{name:'Synthetic Moss eligibility'})).toBeVisible();
  await expect(desk.getByText('Showing flags from 2028-02-26 through 2028-03-03.')).toBeVisible();
  expect(requests).toBe(5);
  expect(await desk.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});
