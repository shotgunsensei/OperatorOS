import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
for(const mode of ['current','changed','forbidden'] as const){
  test('phone manager checks exact mixed deadline handoff before download: '+mode,async({page})=>{
    await page.setViewportSize({width:390,height:844});
    await page.clock.setFixedTime(new Date(2027,5,9,12));
    const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionDeadlineCollisions} from './src/components/industry/ConstructionDeadlineCollisions';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionDeadlineCollisions tenantId="lab-org" canWrite open={()=>{}}/>);`,loader:'tsx',resolveDir:web},
      bundle:true,write:false,outfile:'permit-deadline-handoff.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
      format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
    const origin='http://127.0.0.1:42017',path='/api/modules/permit-warranty/deadline-collisions',due='2027-06-10';
    const source=[
      {id:'private-record-1',kind:'inspection_correction',projectId:'private-project-1',jobTitle:'North renovation',title:'Exit sign correction',status:'assigned',version:4,sourceReference:'PRIVATE authority reference'},
      {id:'private-record-2',kind:'warranty',projectId:'private-project-2',jobTitle:'South build',title:'Door closer',status:'awaiting_review',version:2,sourceReference:null},
    ];
    const review={id:'private-review',decision:'triage_plan_recorded',note:'PRIVATE review note',reviewedAt:'2027-06-09T11:00:00.000Z',deadlines:source};
    const task={id:'private-task',version:2,due,projectId:source[0].projectId,correctionId:source[0].id,correctionVersion:4,
      instruction:'PRIVATE handoff instruction',workerNote:'PRIVATE staff reply',managerNote:null,status:'acknowledged',current:true};
    const group={due,sha256:'a'.repeat(64),jobCount:2,deadlines:source,current:review,history:[review],followThrough:[task]};
    const queued={due:'2027-06-11',sha256:'b'.repeat(64),jobCount:2,current:null,history:[],followThrough:[],deadlines:[
      {...source[0],id:'queued-correction',jobTitle:'East flooring',title:'Inspect the loading ramp'},
      {...source[1],id:'queued-warranty',jobTitle:'West floor',title:'Repair side rail'},
    ]};
    let reads=0;const writes:string[]=[];let downloads=0;
    page.on('download',()=>downloads++);
    await page.route('**/*',async r=>{
      const req=r.request(),url=new URL(req.url());if(url.origin!==origin)return r.abort();
      if(url.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><main></main>'});
      if(url.pathname!==path)return r.abort();
      if(req.method()!=='GET'){writes.push(req.method());return r.abort();}
      expect(req.headers()['x-tenant-id']).toBe('lab-org');expect(url.searchParams.get('asOf')).toBe('2027-06-09');reads++;
      if(reads>1&&mode==='forbidden')return r.fulfill({status:403,json:{error:'Denied'}});
      const fresh=reads>1&&mode==='changed'?{...group,followThrough:[{...task,version:3,status:'returned'}]}:group;
      return r.fulfill({json:{asOf:'2027-06-09',through:'2027-06-16',groups:[fresh,queued],historical:[]}});
    });
    await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.getByText('Inspection and warranty deadlines on the same date',{exact:true}).click();
    const handoff=page.getByRole('button',{name:'Download current internal deadline handoff'});
    if(mode==='current'){
      const first=page.getByRole('article').filter({hasText:'North renovation'});
      const second=page.getByRole('article').filter({hasText:'East flooring'});
      await second.getByRole('button',{name:'Review exact deadline group'}).click();
      await second.getByLabel('Triage note').fill('Keep this private draft while I check another date.');
      const search=page.getByRole('searchbox',{name:'Find deadline dates or jobs'});
      const filter=page.getByRole('combobox',{name:'Deadline review state'});
      await filter.selectOption('needs-review',{timeout:3500});
      await expect(first).toBeHidden();
      await expect(second).toBeVisible();
      await search.fill('  LOADING  2027-06-11 ');
      await expect(second).toBeVisible();
      await search.fill('private review note');
      await expect(page.getByText('No loaded deadline groups match these filters.')).toBeVisible();
      await expect(second).toBeHidden();
      await page.getByRole('button',{name:'Clear deadline filters'}).click();
      await expect(search).toBeFocused();
      await expect(filter).toHaveValue('all');
      await expect(second.getByLabel('Triage note')).toHaveValue('Keep this private draft while I check another date.');
      expect(reads).toBe(1);expect(writes).toEqual([]);
      const [download]=await Promise.all([page.waitForEvent('download',{timeout:5000}),first.getByRole('button',{name:'Download current internal deadline handoff'}).click()]);
      const contents=await readFile((await download.path())!,'utf8');
      expect(download.suggestedFilename()).toBe('permit-deadline-handoff-2027-06-10.txt');
      expect(contents).toContain('Recorded date: 2027-06-10');
      expect(contents).toContain('2 open deadlines across 2 job(s)');
      expect(contents).toContain('Manager review: Internal triage plan recorded');
      expect(contents).toContain('North renovation | Exit sign correction | Inspection correction · Recorded status: assigned · Follow-through: acknowledged');
      expect(contents).toContain('South build | Door closer | Warranty follow-up · Recorded status: awaiting review');
      expect(contents).not.toMatch(/PRIVATE|private-|aaaaaa/);
      await expect(page.getByRole('status')).toContainText('Internal handoff downloaded. No deadline changed');
    }else{
      await handoff.first().click();
      await expect(page.getByRole('alert')).toContainText('No file was downloaded');
      expect(downloads).toBe(0);
      await expect(handoff).toHaveCount(0);
    }
    expect(reads).toBe(2);expect(writes).toEqual([]);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
}

for(const mode of ['lost-saved','wrong-receipt','direct'] as const){
  test('phone worker confirms only the exact submitted deadline response: '+mode,async({page})=>{
    await page.setViewportSize({width:390,height:844});
    const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionDeadlineFollowThroughInbox} from './src/components/industry/ConstructionDeadlineCollisions';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionDeadlineFollowThroughInbox tenantId="lab-org" canWrite />);`,loader:'tsx',resolveDir:web},
      bundle:true,write:false,outfile:'permit-worker-follow-through.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
      format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
    const origin='http://127.0.0.1:42017',path='/api/modules/permit-warranty/deadline-collisions/follow-through/';
    const task={id:'exact-task',version:2,due:'2027-06-10',projectId:'north',correctionId:'exit-sign',correctionVersion:4,
      instruction:'Check the replacement sign.',workerNote:null,managerNote:null,status:'assigned',current:true};
    const note='Crew received the revised sign.';
    const saved={...task,version:3,status:'acknowledged',workerNote:note};
    let reads=0,writes=0;
    await page.route('**/*',async r=>{
      const req=r.request(),url=new URL(req.url());if(url.origin!==origin)return r.abort();
      if(url.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><main></main>'});
      expect(req.headers()['x-tenant-id']).toBe('lab-org');
      if(url.pathname===path+'inbox'&&req.method()==='GET'){
        expect(url.search).toBe('');reads++;
        return r.fulfill({json:{tasks:[writes?(mode==='wrong-receipt'?{...saved,correctionId:'another-correction'}:saved):task]}});
      }
      if(url.pathname===path+task.id&&req.method()==='PATCH'){
        writes++;
        expect(req.postDataJSON()).toEqual({expectedVersion:2,action:'acknowledge',note});
        if(mode==='lost-saved')return r.abort();
        return r.fulfill({json:{task:mode==='direct'?saved:{...saved,projectId:'other'}}});
      }
      return r.abort();
    });
    await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.getByText('My assigned deadline follow-through',{exact:true}).click();
    await page.getByRole('combobox',{name:/Your action/}).selectOption('acknowledge');
    await page.getByLabel('Response note',{exact:true}).fill(note);
    const submit=page.getByRole('button',{name:'Record my follow-through response'});
    await submit.click();
    if(mode==='wrong-receipt'){
      await expect(page.getByRole('alert')).toContainText('No response could be confirmed');
      await expect(page.getByRole('status')).toHaveCount(0);
      await expect(submit).toBeDisabled();
      await expect(page.getByLabel('Response note',{exact:true})).toHaveValue(note);
    }else{
      await expect(page.getByRole('status')).toContainText('Response recorded.');
      await expect(page.getByText('Your response: '+note)).toBeVisible();
      await expect(submit).toHaveCount(0);
    }
    expect(writes).toBe(1);
    expect(reads).toBe(mode==='direct'?1:2);
  });
}

test('phone manager keeps the exact dated review draft and request ID after a mismatched receipt',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.clock.setFixedTime(new Date(2027,5,9,12));
  const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionDeadlineCollisions} from './src/components/industry/ConstructionDeadlineCollisions';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionDeadlineCollisions tenantId="lab-org" canWrite open={()=>{}}/>);`,loader:'tsx',resolveDir:web},
    bundle:true,write:false,outfile:'permit-exact-review.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  const origin='http://127.0.0.1:42017',path='/api/modules/permit-warranty/deadline-collisions',due='2027-06-10';
  const note='Keep this exact manager note.';
  const deadlines=[
    {id:'correction',kind:'inspection_correction',projectId:'north',jobTitle:'North',title:'Exit sign correction',status:'assigned',version:4,sourceReference:null},
    {id:'warranty',kind:'warranty',projectId:'south',jobTitle:'South',title:'Door closer',status:'reported',version:2,sourceReference:null},
  ];
  const sha256='a'.repeat(64);
  const review={id:'saved',due,sourceSha256:sha256,previousReviewId:null,decision:'exception_open',note,reviewedAt:'2027-06-09T11:00:00Z',deadlines};
  const requests: unknown[]=[];
  let reads=0;
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><main></main>'});
    expect(req.headers()['x-tenant-id']).toBe('lab-org');
    if(url.pathname===path&&req.method()==='GET'){
      reads++;
      return route.fulfill({json:{asOf:'2027-06-09',through:'2027-06-16',groups:[{due,sha256,jobCount:2,deadlines,
        current:reads>1?review:null,history:reads>1?[review]:[]}],historical:[]}});
    }
    if(url.pathname===path+'/'+due+'/review'&&req.method()==='POST'){
      requests.push(req.postDataJSON());
      return route.fulfill({json:{review:requests.length===1?{...review,due:'2027-06-11'}:review,replayed:requests.length===2}});
    }
    return route.abort();
  });
  await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Inspection and warranty deadlines on the same date',{exact:true}).click();
  await page.getByRole('button',{name:'Review exact deadline group'}).click();
  await page.getByLabel('Internal decision').selectOption('exception_open');
  await page.getByLabel('Triage note').fill(note);
  await page.getByRole('checkbox').check();
  const save=page.getByRole('button',{name:'Save exact internal review'});
  await save.click();
  await expect(page.getByRole('alert')).toContainText('did not match this date');
  await expect(page.getByRole('status')).toHaveCount(0);
  await expect(page.getByLabel('Triage note')).toHaveValue(note);
  await expect(page.getByRole('checkbox')).toBeChecked();
  expect(reads).toBe(1);
  await save.click();
  await expect(page.getByRole('status')).toContainText('Internal review saved.');
  await expect(save).toHaveCount(0);
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({expectedSha256:sha256,previousReviewId:null,decision:'exception_open',note,requestId:expect.any(String)});
  expect(requests[1]).toEqual(requests[0]);
});
