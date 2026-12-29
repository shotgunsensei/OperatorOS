import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

for(const receipt of ['exact','wrong-count'] as const)test('Manager phone verifies internal audience receipt: '+receipt,async({page})=>{
  const origin='http://127.0.0.1:41894',tenant='church-consent-tenant';
  const path='/api/modules/church-ops/industry-operations';
  const writes:unknown[]=[];
  const base={tenantId:tenant,version:1,updatedAt:'2027-12-05T14:00:00Z'};
  const records:Array<Record<string,unknown>>=[
    {...base,id:'40c32e32-aaa1-485b-8171-112233445566',kind:'service',status:'planned',title:'Synthetic Sunday',data:{date:'2027-12-06',time:'10:00',location:'North campus'}},
    {...base,id:'av-active',kind:'volunteer',status:'active',title:'Synthetic active AV',data:{team:'AV'}},
    {...base,id:'av-inactive',kind:'volunteer',status:'inactive',title:'Synthetic inactive AV',data:{team:'AV'}},
    {...base,id:'welcome',kind:'volunteer',status:'active',title:'Synthetic welcoming volunteer',data:{team:'Welcome'}},
    {...base,id:'known-qualifies',kind:'volunteer_consent',status:'opted_in',title:'Consent',data:{volunteerId:'av-active',channel:'email'}},
    {...base,id:'known-inactive',kind:'volunteer_consent',status:'opted_in',title:'Consent',data:{volunteerId:'av-inactive',channel:'email'}},
    {...base,id:'known-other-team',kind:'volunteer_consent',status:'opted_in',title:'Consent',data:{volunteerId:'welcome',channel:'email'}},
    {...base,id:'known-sms',kind:'volunteer_consent',status:'opted_in',title:'Consent',data:{volunteerId:'av-active',channel:'sms'}},
    {...base,id:'draft',kind:'communication_draft',status:'draft',title:'Fixture reminder',data:{team:'AV',channel:'email',message:'Fictional text.',audienceCount:'',audienceDigest:''}},
  ];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Drafts from './src/components/industry/ChurchCommunicationDrafts';
    import {useIndustryRecords} from './src/components/industry/useIndustryRecords';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    function Fixture() {
      const workflow=useIndustryRecords('church-ops',${JSON.stringify(tenant)},true);
      return workflow.canManage?<><Drafts records={workflow.records} disabled={workflow.working||workflow.refreshRequired} create={workflow.create} update={workflow.update}
        run={async(action,done)=>{try{await action();done?.();}catch{}}}/>{workflow.mutationError&&<p role="alert">{workflow.mutationError}</p>}</>:null;
    }
    createRoot(document.getElementById('root')!).render(<Fixture/>);
  `},bundle:true,write:false,outfile:'church-consent-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path&&route.request().method()==='GET')return route.fulfill({json:{records,nextCursor:null,capabilities:{manager:true}}});
    if(url.pathname===path&&route.request().method()==='POST'){
      const body=route.request().postDataJSON();writes.push(body);const row={...base,id:'clone',...body};
      records.push(row);return route.fulfill({status:201,json:row});
    }
    if(url.pathname===path+'/clone'&&route.request().method()==='PATCH'){
      const body=route.request().postDataJSON();writes.push(body);const row=records.find(r=>r.id==='clone')!;
      Object.assign(row,{title:body.title,version:2,data:{...row.data as Record<string,unknown>,...body.data}});
      return route.fulfill({json:row});
    }
    if(url.pathname===path+'/draft'&&route.request().method()==='PATCH'){
      const body=route.request().postDataJSON();writes.push(body);
      const current=records.find(row=>row.id==='draft')!;
      Object.assign(current,{status:body.status,version:2,data:{...current.data as Record<string,unknown>,...body.data}});
      return route.fulfill({json:receipt==='wrong-count'?{...current,data:{...current.data as Record<string,unknown>,audienceCount:'2'}}:current});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church consent fixture script');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByText('Consent and communication drafts',{exact:true}).click();
  const entry=page.getByRole('article',{name:'Fixture reminder'});
  await expect(entry.getByText('1 currently opted-in active volunteers for this team and channel.')).toBeVisible();
  await entry.getByRole('button',{name:'Preview consent audience',exact:true}).click();
  await expect(entry.getByText('Review this internal draft with 1 eligible volunteers. Nothing will be sent.')).toBeVisible();
  await entry.getByRole('button',{name:'Lock audience review',exact:true}).click();
  if(receipt==='exact')await expect(entry.getByText('Locked audience count at review: 1. This is not a current send list.')).toBeVisible();
  else{
    await expect(page.getByRole('alert')).toContainText('The exact saved record could not be verified.');
    await expect(entry.getByText('Locked audience count at review:',{exact:false})).toHaveCount(0);
    await expect(entry.getByRole('region',{name:'Internal audience review'})).toBeVisible();
    await expect(entry.getByRole('button',{name:'Lock audience review'})).toBeDisabled();
  }
  expect(writes).toEqual([{status:'reviewed',expectedVersion:1,data:{audienceCount:'1',
    audienceDigest:createHash('sha256').update(JSON.stringify(['known-qualifies'])).digest('hex')}}]);
  await expect(entry.getByRole('button',{name:/send|export/i})).toHaveCount(0);
  if(receipt==='exact'){
    const editor=page.getByRole('form',{name:'Prepare communication draft'});
    await editor.getByLabel('Operational message template').selectOption('service-reminder');
    await expect(editor.getByRole('button',{name:'Save internal draft',exact:true})).toBeDisabled();
    await editor.getByRole('button',{name:'Clear draft editor'}).click();
    await entry.getByRole('button',{name:'Reuse text as a new internal draft'}).click();
    await expect(editor.getByLabel('Draft text')).toHaveValue('Fictional text.');
    await editor.getByLabel('Draft title').fill('New internal reminder');
    await editor.getByRole('button',{name:'Save internal draft',exact:true}).click();
    const clone=page.getByRole('article',{name:'New internal reminder'});
    await expect(clone).toContainText('1 currently opted-in active volunteers');
    expect(writes[1]).toEqual({kind:'communication_draft',status:'draft',title:'New internal reminder',
      data:{team:'AV',channel:'email',message:'Fictional text.',audienceDigest:'',audienceCount:''}});
    await clone.getByRole('button',{name:'Edit private draft'}).click();
    await editor.getByLabel('Draft text').fill('Revised operational reminder.');
    await editor.getByRole('button',{name:'Save revised internal draft'}).click();
    await expect(clone).toContainText('Revised operational reminder.');
    expect(writes[2]).toEqual({expectedVersion:1,title:'New internal reminder',
      data:{team:'AV',channel:'email',message:'Revised operational reminder.',audienceDigest:'',audienceCount:''}});
    await expect(entry).toContainText('Fictional text.');
    await expect(entry).toContainText('Reviewed, not sent');
    await editor.getByLabel('Operational message template').selectOption('service-reminder');
    await editor.getByLabel('Exact planned service').selectOption('40c32e32-aaa1-485b-8171-112233445566');
    await editor.getByRole('button',{name:'Fill template from selected service'}).click();
    await expect(editor.getByLabel('Draft text')).toHaveValue(/2027-12-06 10:00 local time at North campus/);
    await editor.getByLabel('Volunteer team').selectOption('AV');
    await expect(editor.getByRole('button',{name:'Save internal draft',exact:true})).toBeEnabled();
  }

});
