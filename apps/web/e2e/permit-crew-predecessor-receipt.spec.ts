import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('milestone prerequisite keeps the manager draft and exact request on an unrelated receipt',async ({page})=>{
  await page.setViewportSize({width:390,height:844});
  const bundle=await build({stdin:{contents:`
    import {createRoot} from 'react-dom/client';
    import {ConstructionCrewPredecessors as Panel} from './src/components/industry/ConstructionCrewPredecessors';
    localStorage.setItem('activeTenantId','lab-org');
    createRoot(document.querySelector('main')).render(<Panel tenantId="lab-org" projectId="job-a" canWrite milestones={[
      {id:'child',title:'Drywall crew',status:'proposed',version:2,data:{start:'2027-01-06'}},
      {id:'parent',title:'Rough-in proof',status:'proposed',version:3,data:{due:'2027-01-05'}}
    ]}/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'permit-crew-predecessor-receipt.js',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  const origin='http://127.0.0.1:42017',endpoint='/api/modules/permit-warranty/projects/job-a/crew-dispatch/dependencies';
  const reason='Wait for rough-in proof before confirming drywall.';
  const recordedAt='2027-01-05T12:00:00.000Z';
  const linked={id:'link-a',recordedAt,data:{projectId:'job-a',action:'link',milestoneId:'child',
    predecessorId:'parent',previousLinkId:null,reason,milestoneVersion:2,predecessorVersion:3,edition:1}};
  const clearReason='Rough-in evidence verified in the field.';
  const cleared={id:'link-b',recordedAt,data:{...linked.data,action:'clear',predecessorId:null,predecessorVersion:null,
    previousLinkId:linked.id,edition:2,reason:clearReason}};
  let reads=0,requestId='',writes=0,latest:typeof linked|typeof cleared|undefined;
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<main></main>'});
    if(url.pathname!==endpoint)return route.abort();
    expect(req.headers()['x-tenant-id']).toBe('lab-org');
    if(req.method()==='GET'){reads++;return route.fulfill({json:{links:latest?[latest]:[],history:latest?[latest]:[]}});}
    writes++;
    const body=req.postDataJSON();
    if(writes>2){
      expect(body).toMatchObject({action:'clear',milestoneId:'child',previousLinkId:'link-a',reason:clearReason,expectedMilestoneVersion:2});
      expect(body).not.toHaveProperty('predecessorId');
      if(writes===3)requestId=body.requestId;else expect(body.requestId).toBe(requestId);
      if(writes===4)latest=cleared;
      const link=writes===3?{...cleared,data:{...cleared.data,edition:1}}:cleared;
      return route.fulfill({status:writes===3?201:200,json:{link,replayed:writes===4}});
    }
    expect(body).toMatchObject({action:'link',milestoneId:'child',predecessorId:'parent',previousLinkId:null,reason,
      expectedMilestoneVersion:2,expectedPredecessorVersion:3,requestId:expect.any(String)});
    if(writes===1)requestId=body.requestId;else expect(body.requestId).toBe(requestId);
    if(writes===2)latest=linked;
    const link=writes===1?{...linked,data:{...linked.data,projectId:'other-job'}}:linked;
    return route.fulfill({status:writes===1?201:200,json:{link,replayed:writes===2}});
  });
  await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Internal milestone predecessors',{exact:true}).click();
  await page.getByLabel('Dependent milestone').selectOption('child');
  await page.getByLabel('Earlier predecessor milestone').selectOption('parent');
  await page.getByLabel('Manager reason').fill(reason);
  const save=page.getByRole('button',{name:'Save exact milestone prerequisite'});
  await save.click();
  await expect(page.getByRole('alert')).toContainText('could not be verified');
  await expect(page.getByRole('status')).toHaveCount(0);
  await expect(page.getByLabel('Manager reason')).toHaveValue(reason);
  expect(reads).toBe(1);
  await save.click();
  await expect(page.getByRole('status')).toContainText('No existing confirmed dispatch was changed.');
  await expect.poll(()=>reads).toBe(2);
  await page.getByLabel('Prerequisite action').selectOption('clear');
  await page.getByLabel('Manager reason').fill(clearReason);
  await save.click();
  await expect(page.getByRole('alert')).toContainText('could not be verified');
  await expect(page.getByRole('status')).toHaveCount(0);
  await expect(page.getByLabel('Manager reason')).toHaveValue(clearReason);
  expect(reads).toBe(2);
  await save.click();
  await expect(page.getByRole('status')).toContainText('No existing confirmed dispatch was changed.');
  await expect(page.getByLabel('Prerequisite action')).toHaveValue('link');
  await expect.poll(()=>reads).toBe(3);
  expect(writes).toBe(4);
});

test('390px manager reviews and moves the entire dependent planned chain with exact retry',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionCrewScheduleMove as Panel} from './src/components/industry/ConstructionCrewScheduleMove';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<Panel tenantId="lab-org" projectId="job-a" canWrite milestones={[{id:'parent',title:'Rough-in',status:'scheduled',version:2,data:{start:'2028-01-01'}},{id:'child',title:'Drywall',status:'scheduled',version:3,data:{start:'2028-01-03'}}]}/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'permit-crew-schedule-move.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const origin='http://127.0.0.1:42017',endpoint='/api/modules/permit-warranty/projects/job-a/crew-dispatch/dependency-schedule-moves';
 const review={projectId:'job-a',milestoneId:'parent',deltaDays:3,sha256:'a'.repeat(64),blockers:[],moves:[{id:'parent',title:'Rough-in',version:2,start:'2028-01-01',due:'2028-01-02',nextStart:'2028-01-04',nextDue:'2028-01-05'},{id:'child',title:'Drywall',version:3,start:'2028-01-03',due:'2028-01-04',nextStart:'2028-01-06',nextDue:'2028-01-07'}]};
 const receipt={id:'move-one',projectId:'job-a',reason:'Reviewed supply lead time.',recordedAt:'2028-01-01T00:00:00Z',review};let posts=0,first:unknown;
 await page.route('**/*',async r=>{const req=r.request(),u=new URL(req.url());if(u.origin!==origin)return r.abort();if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});
  if(u.pathname===endpoint+'/preview'){expect(req.postDataJSON()).toEqual({milestoneId:'parent',deltaDays:3});return r.fulfill({json:{review}});}
  if(u.pathname===endpoint&&req.method()==='POST'){const command=req.postDataJSON();posts++;expect(command).toMatchObject({milestoneId:'parent',deltaDays:3,expectedSha256:review.sha256,reason:receipt.reason,confirmMove:true});if(posts===1){first=command;return r.abort('failed');}expect(command).toEqual(first);return r.fulfill({json:{receipt,replayed:true}});}
  if(u.pathname===endpoint)return r.fulfill({json:{receipts:posts?[receipt]:[]}});return r.abort();});
 await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByText('Move dependent planned milestone dates',{exact:true}).click();await page.getByLabel('Starting planned milestone').selectOption('parent');await page.getByLabel('Planned calendar day offset',{exact:false}).fill('3');await page.getByRole('button',{name:'Review entire dependent schedule'}).click();
 await expect(page.getByText('Proposed: 2028-01-06 to 2028-01-07')).toBeVisible();await page.getByLabel('Manager reason').fill(receipt.reason);await page.getByLabel('I verified the original dependencies',{exact:false}).check();await page.getByRole('button',{name:'Apply reviewed planned date movement'}).click();await expect(page.getByRole('alert')).toContainText('may have committed');await page.getByRole('button',{name:'Confirm the same schedule movement'}).click();await expect(page.getByRole('status')).toContainText('Dependent planned dates updated');expect(posts).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
