import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
const host='http://127.0.0.1:41987';
const tenant='synthetic-permit-date-review';
const base='/api/modules/permit-warranty/projects/synthetic-job';
const digest='a'.repeat(64);
const editionDigest='b'.repeat(64);
const attestedAt='2026-12-10T16:00:00Z';
const day=(offset:number)=>new Date(Date.UTC(2026,11,13+offset)).toISOString().slice(0,10);
const edition={id:'asset-2',recordedAt:'2026-12-12T16:00:00Z',data:{
  assetTag:'PUMP-7',equipment:'Synthetic water pump',startsOn:day(-300),endsOn:day(14),warrantyReference:'SYN-WRITTEN-2',
  reviewNote:'Exact dates reviewed by synthetic manager',edition:2,sourceId:'turnover-2',sourceSerial:2,sourceAttestedAt:attestedAt,sourceSha256:digest,editionSha256:editionDigest,
}};
const prior={...edition,id:'asset-1',data:{...edition.data,edition:1,endsOn:day(1),warrantyReference:'SYN-OLD-1'}};
const endpoint=base+'/equipment-warranty-register';
const packetList=base+'/closeout-packets';
const exactSource=packetList+'/turnover-2/handoff?digest='+digest;

test.use({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
test('equipment date review opens the exact written source and withholds stale turnover on phone',async({page})=>{
  await page.clock.setFixedTime(new Date('2026-12-13T15:00:00Z'));
  const bundle=await build({
    stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {ConstructionEquipmentWarranty} from './src/components/industry/ConstructionEquipmentWarranty';
      localStorage.setItem('activeTenantId','${tenant}');
      createRoot(document.getElementById('root')).render(<ConstructionEquipmentWarranty tenantId="${tenant}" projectId="synthetic-job" canWrite />);
    `},
    bundle:true,write:false,outfile:'permit-date-review.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  });
  const requests:string[]=[];
  let sourceState:'current'|'superseded'='current';
  const follow=endpoint+'/asset-2/expiry-followup',writes:string[]=[];
  const plan={id:'plan-1',action:'plan',recordedAt:'2026-12-13T15:00:00Z',reviewOn:day(3)};
  const checked={id:'checked-1',action:'reviewed',recordedAt:'2026-12-14T16:00:00Z',planId:plan.id};
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==host)return route.abort();
    if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',
      body:'<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main id="root"></main></body></html>'});
    if(url.pathname===follow&&req.method()==='POST'){
      expect(req.headers()['x-tenant-id']).toBe(tenant);
      const action=writes.length?'reviewed':'plan';
      expect(req.postDataJSON()).toEqual({action,requestId:expect.any(String),expectedEditionSha256:editionDigest,
        expectedEndsOn:day(14),expectedSourceSha256:digest,...(action==='plan'?{reviewOn:day(3)}:{planId:plan.id})});
      writes.push(action);
      return route.fulfill({status:201,json:{receipt:action==='plan'?plan:checked}});
    }
    expect(req.method()).toBe('GET');
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    const address=url.pathname+url.search;
    requests.push(address);
    if(address===endpoint)return route.fulfill({json:{editions:[edition,prior]}});
    if(address===follow)return route.fulfill({json:{state:writes.length>1?'reviewed':writes.length?'planned':'unplanned',editionId:edition.id,
      endsOn:day(14),today:day(0),editionSha256:editionDigest,sourceSha256:digest,canPlan:!writes.length,canComplete:writes.length===1,
      plan:writes.length?plan:null,review:writes.length>1?checked:null}});
    if(address===packetList)return route.fulfill({json:{packets:[{id:'turnover-2',digest,serial:2,attestedAt,format:'operatoros-permit-closeout-v2'}]}});
    if(address===exactSource)return route.fulfill({json:{state:sourceState,version:2,digest,attestedAt,
      summary:sourceState==='current'?{internalRecordCount:3,originalFilesIncluded:0}:null}});
    return route.abort();
  });
  await page.goto(host+'/fixture');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const upcoming=page.getByRole('region',{name:'Upcoming stated end dates'});
  const review=upcoming.getByRole('button',{name:'Review PUMP-7 · '+day(14),exact:true});
  await expect(review).toBeVisible();
  await expect(upcoming.getByRole('button')).toHaveCount(1);
  expect(requests.slice().sort()).toEqual([endpoint,packetList].sort());

  await review.click();
  const asset=page.getByRole('heading',{name:'PUMP-7 · Synthetic water pump'});
  await expect(asset).toBeFocused();
  await expect(page.getByRole('status')).toContainText('Turnover version 2 verified for asset edition 2. Written date source: SYN-WRITTEN-2.');
  expect(requests.slice(2)).toEqual([exactSource,endpoint]);

  const followup=page.getByRole('region',{name:'Internal warranty date follow-up'});
  await followup.getByRole('button',{name:'Open internal date check'}).click();
  await followup.getByLabel('Check dates by').fill(day(3));
  expect(writes).toHaveLength(0);
  await followup.getByRole('button',{name:'Take responsibility for checking dates'}).click();
  await expect(followup.getByText('Internal check planned for '+day(3)+' UTC.',{exact:true})).toBeVisible();
  await followup.getByRole('button',{name:'Reload date check follow-up'}).click();
  await expect(followup.getByText('Internal check planned for '+day(3)+' UTC.',{exact:true})).toBeVisible();
  expect(writes).toEqual(['plan']);
  await followup.getByRole('checkbox',{name:/I checked the exact written dates/}).check();
  await followup.getByRole('button',{name:'Record that I checked the dates'}).click();
  await expect(followup.getByText('Written dates checked '+day(1)+' UTC.',{exact:true})).toBeVisible();
  expect(writes).toEqual(['plan','reviewed']);
  await expect(page.getByText('Stated dates '+day(-300)+' to '+day(14)+' · Edition 2',{exact:true})).toBeVisible();

  sourceState='superseded';
  await review.click();
  await expect(page.getByRole('status')).toContainText('This exact asset edition or its current turnover source could not be confirmed.');
  await expect(page.getByText(/Turnover version 2 verified for/)).toHaveCount(0);
  await expect(page.getByText('Stated dates '+day(-300)+' to '+day(14)+' · Edition 2',{exact:true})).toBeVisible();
  await expect(review).toBeVisible();
  await expect(followup).toHaveCount(0);
  expect(requests.slice(2)).toEqual([exactSource,endpoint,follow,follow,follow,follow,exactSource,endpoint]);
});

test('equipment manager keeps entered dates while deliberately rebinding to a current turnover packet',async({page})=>{
  const nextDigest='c'.repeat(64),nextPath=packetList+'/turnover-3/handoff?digest='+nextDigest;
  const current={id:'turnover-3',digest:nextDigest,serial:3,attestedAt,format:'operatoros-permit-closeout-v2'};
  const old={id:'turnover-2',digest,serial:2,attestedAt,format:'operatoros-permit-closeout-v2'};
  const bundle=await build({
    stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {ConstructionEquipmentWarranty} from './src/components/industry/ConstructionEquipmentWarranty';
      localStorage.setItem('activeTenantId','${tenant}');
      createRoot(document.getElementById('root')).render(<ConstructionEquipmentWarranty tenantId="${tenant}" projectId="synthetic-job" canWrite />);
    `},
    bundle:true,write:false,outfile:'permit-date-rebind.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  });
  const writes:Record<string,unknown>[]=[],checks:string[]=[];
  let hasSuccessor=false;
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),address=url.pathname+url.search;
    if(url.origin!==host)return route.abort();
    if(address==='/fixture')return route.fulfill({contentType:'text/html',
      body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><main id="root"></main>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(address===endpoint&&req.method()==='GET')return route.fulfill({json:{editions:[edition,prior]}});
    if(address===packetList&&req.method()==='GET')return route.fulfill({json:{packets:hasSuccessor?[old,current]:[old]}});
    if(address===exactSource){checks.push('stale');return route.fulfill({json:{state:'superseded',version:2,digest,attestedAt}});}
    if(address===nextPath){checks.push('current');return route.fulfill({json:{state:'current',version:3,digest:nextDigest,attestedAt}});}
    if(address===endpoint&&req.method()==='POST'){
      const body=req.postDataJSON();writes.push(body);
      expect(body).toMatchObject({assetTag:'PUMP-7',sourceId:'turnover-3',sourceSha256:nextDigest,expectedVersion:2,
        startsOn:edition.data.startsOn,endsOn:edition.data.endsOn,reviewNote:'Synthetic successor holds the same written dates.'});
      return route.fulfill({status:201,json:{edition:{...edition,id:'asset-3',data:{...edition.data,edition:3,sourceId:'turnover-3',sourceSerial:3,sourceSha256:nextDigest}}}});
    }
    return route.abort();
  });
  await page.goto(host+'/fixture');await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByRole('button',{name:'Correct PUMP-7',exact:true}).click();
  const selected=page.getByLabel('Attested turnover packet');
  const submit=page.getByRole('button',{name:'Record corrected edition'});
  const reason=page.getByLabel('Correction reason');
  await expect(selected).toHaveValue('');
  await reason.fill('Synthetic successor holds the same written dates.');
  await selected.selectOption('turnover-2');
  await expect(page.getByText('This turnover version could not be confirmed as current. Your entered dates are unchanged.',{exact:true})).toBeVisible();
  await expect(submit).toBeDisabled();
  expect(writes).toEqual([]);
  hasSuccessor=true;
  await page.getByRole('button',{name:'Refresh turnover sources without clearing dates'}).click();
  await expect(reason).toHaveValue('Synthetic successor holds the same written dates.');
  await expect(page.getByLabel('Stated warranty end')).toHaveValue(edition.data.endsOn);
  await expect(selected).toHaveValue('');
  await selected.selectOption('turnover-3');
  await expect(submit).toBeEnabled();
  await page.getByRole('checkbox',{name:/reviewed the written terms/}).check();
  await submit.click();
  await expect(page.getByText('Recorded PUMP-7 edition 3.',{exact:true})).toBeVisible();
  expect(checks).toEqual(['stale','current']);
  expect(writes).toHaveLength(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
