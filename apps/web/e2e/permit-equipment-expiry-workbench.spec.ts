import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('phone manager takes and finishes native equipment date checks across jobs',async({page})=>{
  const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {EquipmentExpiryWorkbench} from './src/components/industry/EquipmentExpiryWorkbench';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<EquipmentExpiryWorkbench tenantId="lab-org" canWrite/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'expiry.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  const origin='http://127.0.0.1:42682',base='/api/modules/permit-warranty',today='2026-12-28',endsOn='2027-01-05',reviewOn='2027-01-02',editionSha256='a'.repeat(64),sourceSha256='b'.repeat(64);
  const row={projectId:'job-a',editionId:'edition-a',assetTag:'AHU-A',jobTitle:'North shop',equipment:'Air handler',endsOn,editionSha256,sourceSha256};
  const neighbor={...row,projectId:'job-b',editionId:'edition-b',assetTag:'AHU-B',jobTitle:'South shop'};
  let phase:'unplanned'|'planned'|'reviewed'='unplanned',stale=false,writes=0,readback=0;
  const plan={id:'plan-a',action:'plan',reviewOn,recordedAt:today+'T12:00:00Z'},review={id:'review-a',action:'reviewed',planId:plan.id,recordedAt:today+'T12:00:00Z'};
  await page.route('**/*',async r=>{
    const url=new URL(r.request().url());if(url.origin!==origin)return r.abort();
    if(url.pathname==='/')return r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});
    expect(r.request().headers()['x-tenant-id']).toBe('lab-org');
    if(url.pathname===base+'/equipment-warranty-expiry-workbench')return r.fulfill({json:{today,withheld:0,next:null,rows:[
      ...(phase==='reviewed'?[]:[{...row,state:phase,due:phase==='planned'?reviewOn:endsOn}]),
      {...neighbor,state:'unplanned',due:endsOn}]}});
    const native=(target:typeof row)=>base+'/projects/'+target.projectId+'/equipment-warranty-register/'+target.editionId+'/expiry-followup';
    if(url.pathname===native(neighbor)){expect(r.request().method()).toBe('GET');return r.fulfill({json:{state:'historical'}});}
    if(url.pathname===native(row)){
      if(r.request().method()==='POST'){
        const body=r.request().postDataJSON();expect(body).toMatchObject({expectedEditionSha256:editionSha256,expectedEndsOn:endsOn,expectedSourceSha256:sourceSha256,requestId:expect.any(String)});
        writes++;
        if(phase==='unplanned'){expect(body).toMatchObject({action:'plan',reviewOn});phase='planned';return r.fulfill({status:201,json:{receipt:plan}});}
        expect(body).toMatchObject({action:'reviewed',planId:plan.id});expect(phase).toBe('planned');phase='reviewed';return r.fulfill({status:201,json:{receipt:review}});
      }
      readback++;if(stale)return r.fulfill({json:{state:'historical'}});
      return r.fulfill({json:{state:phase,editionId:row.editionId,today,endsOn,sourceSha256,editionSha256,canPlan:phase==='unplanned',canComplete:phase==='planned',plan:phase==='unplanned'?null:plan,review:phase==='reviewed'?review:null,checkedAfterEnd:false}});
    }
    return r.abort();
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
  const north=page.getByRole('article').filter({hasText:'North shop'}),south=page.getByRole('article').filter({hasText:'South shop'});
  await expect(north).toBeVisible();await expect(south).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await north.getByRole('button',{name:'Open date check for AHU-A'}).click();await north.getByRole('button',{name:'Open internal date check'}).click();
  await north.getByLabel('Check dates by').fill(reviewOn);await north.getByRole('button',{name:'Take responsibility for checking dates'}).click();
  await expect(north).toContainText('My check due '+reviewOn);expect(writes).toBe(1);
  await north.getByRole('button',{name:'Open date check for AHU-A'}).click();await north.getByRole('button',{name:'Open internal date check'}).click();
  await north.getByRole('checkbox').check();await north.getByRole('button',{name:'Record that I checked the dates'}).click();
  await expect(north).toHaveCount(0);await expect(page.getByRole('status')).toContainText('Written dates checked in the native register');expect(writes).toBe(2);expect(readback).toBe(4);
  await page.setViewportSize({width:1280,height:900});await south.getByRole('button',{name:'Open date check for AHU-B'}).click();await south.getByRole('button',{name:'Open internal date check'}).click();
  await expect(south).toContainText('This asset edition or turnover source was superseded');await expect(south.getByRole('button',{name:'Take responsibility for checking dates'})).toHaveCount(0);expect(writes).toBe(2);
});
