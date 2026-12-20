import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone named group leader releases one approved adult while closed history remains private',async({page})=>{
  const origin='http://127.0.0.1:41978',tenant='church-group-tenant';
  const path='/api/modules/church-ops/industry-operations/small-groups';
  const actions:Array<Record<string,unknown>>=[];
  let released=false;
  const meetingReads:boolean[]=[];
  const group={id:'group-a',title:'Synthetic Group A'},member={id:'member-a',name:'Synthetic Adult Member'};
  const meeting={id:'meeting-a',title:'Synthetic meeting',date:'2027-12-05',time:'09:00',status:'closed',version:2};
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
    if(url.pathname===path+'/'+group.id+'/'+meeting.id&&route.request().method()==='GET'){
      meetingReads.push(released);
      return route.fulfill({json:{meeting,members:released?[]:[member],
        history:[],releasedHistory:released?[{id:'kept',memberId:member.id,state:'present',sequence:1,previousId:null}]:[]}});
    }
    if(url.pathname===path+'/'+group.id+'/roster-release')return route.fulfill({json:{groupId:group.id,groupVersion:4,
      eligible:released?[]:[{...member,version:2,approvedRequestId:'adult-approved',approvedRequestVersion:3}]}});
    if(url.pathname===path+'/roster-release'){
      const input=route.request().postDataJSON();actions.push(input);released=true;
      return route.fulfill({status:actions.length===1?201:200,json:{receipt:{id:'staffed-release',memberId:member.id,
        formerMembershipVersion:2,releasedMembershipVersion:3,releasedAt:'2027-12-06T10:00:00.000Z',
        basis:{groupId:group.id,groupVersion:4,approvedRequestId:'adult-approved',approvedRequestVersion:3,
          requestId:actions.length===1?'different-release-request':input.requestId,reason:'member-request'}}}});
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
  await expect(page.getByRole('region',{name:'Meeting attendance'})).toContainText('Synthetic Adult Member');
  await page.getByText('End an approved adult membership',{exact:true}).click();
  await page.getByRole('button',{name:'Load release-eligible memberships',exact:true}).click();
  const form=page.getByRole('form',{name:'Review exact adult membership release'});
  await form.getByLabel('Approved adult membership').selectOption('member-a');
  await form.getByLabel('Recorded release reason').selectOption('member-request');
  await form.getByRole('button',{name:'Review membership release',exact:true}).click();
  const confirmation=page.getByRole('region',{name:'Confirm exact adult membership release'});
  await expect(confirmation).toContainText('Release Synthetic Adult Member from this group only?');
  await confirmation.getByRole('button',{name:'Confirm membership release',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('The exact release could not be verified');
  await expect(page.getByText('Adult membership released · Receipt staffed-release',{exact:true})).toHaveCount(0);
  expect(meetingReads).toEqual([false]);
  await confirmation.getByRole('button',{name:'Retry exact release',exact:true}).click();
  await expect(page.getByText('Adult membership released · Receipt staffed-release',{exact:true})).toBeVisible();
  await expect(page.getByRole('region',{name:'Meeting attendance'})).toBeVisible();
  await page.getByText('Archived attendance for released memberships',{exact:true}).click();
  const attendance=page.getByRole('region',{name:'Meeting attendance'});
  await expect(attendance).toContainText('Former membership member-a · present · Revision 1');
  await expect(attendance).not.toContainText('Synthetic Adult Member');
  expect(meetingReads).toEqual([false,true]);
  expect(actions).toHaveLength(2);
  expect(actions[1]).toEqual(actions[0]);
  expect(actions.slice(0,1)).toEqual([{groupId:'group-a',groupVersion:4,memberId:'member-a',memberVersion:2,
    approvedRequestId:'adult-approved',approvedRequestVersion:3,requestId:expect.any(String),reason:'member-request',confirmed:true}]);
});
