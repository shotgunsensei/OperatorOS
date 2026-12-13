import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Adult group phone leader marks, closes and corrects attendance with retained history',async({page})=>{
  const origin='http://127.0.0.1:41896',tenant='church-group-tenant';
  const path='/api/modules/church-ops/industry-operations/small-groups';
  const actions:Array<Record<string,unknown>>=[],history:Array<Record<string,unknown>>=[];
  const group={id:'group-a',title:'Synthetic Group A'},member={id:'member-a',name:'Synthetic Adult Member'};
  const meeting={id:'meeting-a',title:'Synthetic meeting',date:'2027-12-05',time:'09:00',status:'planned',version:1};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import ChurchSmallGroupLeader from './src/components/industry/ChurchSmallGroups';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchSmallGroupLeader/>);
  `},bundle:true,write:false,outfile:'church-small-group-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path)return route.fulfill({json:{groups:[group]}});
    if(url.pathname===path+'/'+group.id)return route.fulfill({json:{group,members:[member],meetings:[meeting]}});
    if(url.pathname===path+'/'+group.id+'/'+meeting.id)return route.fulfill({json:{meeting,members:[member],history}});
    if(url.pathname===path+'/record'){
      const body=route.request().postDataJSON();actions.push(body);
      if(body.action==='close'){meeting.status='closed';meeting.version=2;}
      else history.push({id:'evidence-'+(history.length+1),memberId:member.id,state:body.state,sequence:history.length+1,
        reason:body.reason??'',previousId:body.previousId??null});
      return route.fulfill({json:{receiptId:'receipt-'+actions.length}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church small-group fixture script');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Load my groups',exact:true}).click();
  await page.getByRole('button',{name:'Synthetic Group A',exact:true}).click();
  await page.getByRole('button',{name:'Synthetic meeting · 2027-12-05 at 09:00',exact:true}).click();
  await page.getByRole('button',{name:'Mark present',exact:true}).click();
  await page.getByRole('button',{name:'Confirm mark',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('receipt-1');
  await page.getByRole('button',{name:'Review meeting closure',exact:true}).click();
  await page.getByRole('button',{name:'Confirm close',exact:true}).click();
  await expect(page.getByText('Meeting closed',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Mark absent',exact:true})).toHaveCount(0);
  await page.getByLabel('Reason for correction (no sensitive details)',{exact:true}).fill('Roll call error');
  await page.getByRole('button',{name:'Review correction to absent',exact:true}).click();
  await page.getByRole('button',{name:'Confirm correct',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('receipt-3');
  await page.getByText('Attendance changes',{exact:true}).click();
  await expect(page.getByRole('list').getByText('present',{exact:true})).toBeVisible();
  await expect(page.getByRole('list').getByText('absent · Roll call error',{exact:true})).toBeVisible();
  expect(actions.map(action=>action.action)).toEqual(['mark','close','correct']);
  expect(actions[2]).toMatchObject({previousId:'evidence-1',memberId:'member-a',meetingVersion:2});
});
