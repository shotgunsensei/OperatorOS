import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone join flow requires adult self-attestation and leader posts exact reviewed roster and group versions',async({page})=>{
  const origin='http://127.0.0.1:41897',tenant='church-join-tenant',base='/api/modules/church-ops/industry-operations/small-group-joins';
  const group={id:'open-group',title:'Synthetic adult group',version:7};
  const writes:unknown[]=[];
  let applied=false,linked=false,approved=false,released=false;
  const releaseBase=base.replace(/small-group-joins$/,'small-groups')+'/self-roster-release';
  const leaveBasis={groupId:'open-group',groupVersion:9,memberId:'exact-member',memberVersion:4,approvedRequestId:'request',approvedRequestVersion:2};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Join, {ChurchSmallGroupJoinReview} from './src/components/industry/ChurchSmallGroupJoin';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(window.location.pathname==='/leader'?<ChurchSmallGroupJoinReview tenantId={${JSON.stringify(tenant)}} groupId="open-group" disabled={false}/>:<Join/>);
  `},bundle:true,write:false,outfile:'church-small-group-join-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/'||url.pathname==='/leader')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===base)return route.fulfill({json:{groups:[group],requests:applied?[{id:'request',title:group.title,groupId:group.id,version:approved?2:1,status:approved?'approved':'pending'}]:[]}});
    if(url.pathname===base+'/apply'){writes.push(route.request().postDataJSON());applied=true;return route.fulfill({json:{requestId:'request',status:'pending',version:1}});}
    if(url.pathname===base+'/open-group/leader')return route.fulfill({json:{requests:approved?[]:[{id:'request',version:1,accountId:'member-one',
      rosterName:linked?'Synthetic verified adult':null,rosterId:linked?'exact-roster':null,groupVersion:7,canApprove:linked}]}});
    if(url.pathname===base+'/action'){writes.push(route.request().postDataJSON());approved=true;return route.fulfill({json:{requestId:'request',status:'approved',version:2}});}
    if(url.pathname===releaseBase+'/request')return route.fulfill({json:released?{receipt:{id:'exact-release'}}:{basis:leaveBasis}});
    if(url.pathname===releaseBase&&route.request().method()==='POST'){
      writes.push(route.request().postDataJSON());released=true;
      return route.fulfill({status:201,json:{receipt:{id:'exact-release',memberId:leaveBasis.memberId}}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church adult group join fixture');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Load groups accepting requests',exact:true}).click();
  await page.getByRole('button',{name:'Review request to join',exact:true}).click();
  await expect(page.getByRole('button',{name:'Submit join request',exact:true})).toBeDisabled();
  await page.getByRole('checkbox',{name:'I confirm I am an adult requesting for myself.',exact:true}).check();
  await page.getByRole('button',{name:'Submit join request',exact:true}).click();
  await expect(page.getByRole('region',{name:'My group requests'})).toContainText('Request history: pending');
  await page.goto(origin+'/leader');
  await page.addScriptTag({content:js.text});
  await page.getByText('Review adult group join requests',{exact:true}).click();
  await page.getByRole('button',{name:'Load pending requests',exact:true}).click();
  await expect(page.getByRole('button',{name:'Review approval',exact:true})).toBeDisabled();
  linked=true;
  await page.getByRole('button',{name:'Load pending requests',exact:true}).click();
  await page.getByRole('button',{name:'Review approval',exact:true}).click();
  await page.getByRole('button',{name:'Confirm approve',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Request approved.');
  expect(writes).toEqual([{groupId:'open-group',groupVersion:7,adultAttested:true},
    {requestId:'request',expectedVersion:1,action:'approve',expectedRosterId:'exact-roster',expectedGroupVersion:7}]);
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Load groups accepting requests',exact:true}).click();
  const review=page.getByRole('button',{name:'Review leaving '+group.title});
  await review.click();
  const confirmation=page.getByRole('region',{name:'Confirm leaving adult group'});
  await expect(confirmation.getByText(/previous approval and attendance stay/)).toBeVisible();
  await confirmation.getByRole('button',{name:'Keep my membership'}).click();
  await expect(confirmation).toHaveCount(0);
  expect(writes).toHaveLength(2);
  await review.click();
  await confirmation.getByRole('button',{name:'Confirm leaving group'}).click();
  await expect(page.getByText('Membership released. Receipt exact-release.')).toBeVisible();
  await expect(page.getByRole('region',{name:'My group requests'})).toContainText('Request history: approved');
  expect(writes).toHaveLength(3);
  expect(writes[2]).toEqual({...leaveBasis,confirmed:true,reason:'member-request',requestId:expect.any(String)});
});
