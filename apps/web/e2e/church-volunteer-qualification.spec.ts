import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone Church coverage distinguishes valid adult role proof, expiry, and revocation',async({page})=>{
  const tenantId='fictional-qualification-church',origin='http://church-role-qualification.invalid';
  const path='/api/modules/church-ops/industry-operations';
  const base={tenantId,version:1,updatedAt:'2026-12-12T15:00:00Z'};
  let records:Array<Record<string,unknown>>=[
    {...base,id:'service',kind:'service',status:'planned',title:'Sunday overnight',data:{date:'2027-01-17',time:'23:30',durationMinutes:'90',location:'Main',handoff:''}},
    {...base,id:'one',kind:'volunteer',status:'active',title:'Taylor Example',data:{team:'Audio',roleNotes:''}},
    {...base,id:'two',kind:'volunteer',status:'active',title:'Riley Example',data:{team:'Audio',roleNotes:''}},
    {...base,id:'slot',kind:'coverage',status:'open',title:'Sound desk',data:{serviceId:'service',assignment:'',volunteerId:'',handoff:'',qualificationCode:'AUDIO-DESK'}},
    {...base,id:'expired',kind:'volunteer_qualification',status:'verified',title:'Verified operational role qualification',
      data:{volunteerId:'one',code:'AUDIO-DESK',from:'2027-01-01',through:'2027-01-17',proofRef:'QF-OLD001'}},
    {...base,id:'valid',kind:'volunteer_qualification',status:'verified',title:'Verified operational role qualification',
      data:{volunteerId:'two',code:'AUDIO-DESK',from:'2027-01-01',through:'2027-01-18',proofRef:'QF-NEW001'}},
  ];
  const commands:unknown[]=[];
  const result=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Church from './src/components/industry/ChurchOperations';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenantId)});
    createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenantId)}} canWrite />);
  `},bundle:true,write:false,outfile:'church-role-qualification.js',format:'iife',platform:'browser',jsx:'automatic',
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
      records=records.map(row=>row.id===id?record:row);
      return route.fulfill({json:{...record,id:'expired'}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  const js=result.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church fixture script');
  await page.addScriptTag({content:js.text});
  const chooser=page.getByLabel('Assign Sound desk');
  await expect(chooser.locator('option[value="one"]')).toHaveJSProperty('disabled',true);
  await expect(chooser.locator('option[value="one"]')).toContainText('Missing verified role qualification');
  await expect(chooser.locator('option[value="two"]')).toHaveJSProperty('disabled',false);
  await page.getByRole('button',{name:/Volunteer roster/}).click();
  await page.getByText('Adult operational role qualifications',{exact:true}).click();
  const valid=page.getByRole('listitem').filter({hasText:'QF-NEW001'});
  await valid.getByRole('button',{name:'Review revocation',exact:true}).click();
  await valid.getByRole('button',{name:'Revoke exact proof',exact:true}).click();
  await expect(page.getByText('The exact saved record could not be verified. Refresh before trying again.').first()).toBeVisible({timeout:1800});
  await expect(valid).not.toContainText('revoked');
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  const qualifications=page.getByText('Adult operational role qualifications',{exact:true});
  await expect(qualifications).toBeVisible();
  if(!await valid.isVisible())await qualifications.click();
  await expect(valid).toContainText('revoked');
  await expect(valid.getByRole('button',{name:'Revoke exact proof',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Service plan',exact:true}).click();
  await expect(chooser.locator('option[value="two"]')).toHaveJSProperty('disabled',true);
  await expect(page.getByRole('button',{name:'Assign role',exact:true})).toBeDisabled();
  expect(commands).toEqual([{status:'revoked',expectedVersion:1}]);
});
