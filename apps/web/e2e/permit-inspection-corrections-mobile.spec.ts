import {expect,test,type Browser} from '@playwright/test';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

async function exercise(browser:Browser,delivery:'lost'|'known'|'untouched'|'handoff'|'reopen'|'wrong-pass'|'stale-review'|'stale-proof'='lost') {
  const host='http://127.0.0.1:41987';
  const tenant='synthetic-permit-tenant';
  const routeBase='/api/modules/permit-warranty/projects/site-a/inspection-corrections';
  const fixture=await build({
    stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {ConstructionInspectionCorrections} from './src/components/industry/ConstructionInspectionCorrections';
      import {brandCssVariables} from './src/lib/brand';
      import './src/app/globals.css';
      const style=document.createElement('style');style.textContent=':root{'+brandCssVariables+'}';document.head.append(style);
      localStorage.setItem('activeTenantId', '${tenant}');
      const actor=location.pathname.split('/').at(-1);
      const visit=document.createElement('h3');visit.tabIndex=-1;visit.textContent='Recorded authority visit AUTH-12';document.body.append(visit);
      const root=createRoot(document.getElementById('root'));
      let proofVersion=1;
      const render=()=>root.render(<ConstructionInspectionCorrections
        openRecordedVisit={(inspection,attempt,version)=>{
          if(inspection==='inspection-a'&&attempt==='result'&&version===1)visit.focus();
        }} tenantId="${tenant}" projectId="site-a" canManage={actor==='assigner'||actor==='reviewer'} canWrite={actor!=='viewer'}
        attempts={[
          {id:'failure',title:'Equipment bracket failed',data:{inspectionId:'inspection-a',occurred:'2026-12-10',outcome:'corrections_required'}},
          {id:'older-pass',title:'Earlier inspection pass',data:{inspectionId:'inspection-a',occurred:'2026-12-09',outcome:'passed',reference:'AUTH-OLD'}},
          {id:'result',version:1,title:'Equipment bracket reinspected',data:{inspectionId:'inspection-a',occurred:'2026-12-12',outcome:'passed',reference:'AUTH-12'}},
          {id:'other-pass',title:'Unrelated equipment pass',data:{inspectionId:'inspection-b',occurred:'2026-12-13',outcome:'passed',reference:'AUTH-OTHER'}}]}
        evidence={[
          {id:'field-note',title:'Private field note, not repair proof',data:{inspectionId:'inspection-a',observed:'2026-12-11',category:'field_note',reference:'NOTE'}},
          {id:'proof',version:proofVersion,title:'Equipment bracket work sheet',data:{inspectionId:'inspection-a',observed:'2026-12-11',category:'correction',reference:'REPAIR-11'}},
          ${delivery==='lost'?"{id:'second-proof',title:'Seal torque photo',data:{inspectionId:'inspection-a',observed:'2026-12-12',category:'photo',reference:'REF-ALT'}},":''}

          {id:'other-proof',title:'Unrelated repair',data:{inspectionId:'inspection-b',observed:'2026-12-11',category:'correction',reference:'OTHER'}}]}
      />);
      window.addEventListener('fixture-repair-reference-revised',()=>{proofVersion++;render();});
      render();
    `},
    bundle:true,write:false,outfile:'permit-correction-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    loader:{'.woff2':'dataurl','.woff':'dataurl'},
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  });
  const js=fixture.outputFiles.find(file=>file.path.endsWith('.js'))!.text;
  const css=fixture.outputFiles.find(file=>file.path.endsWith('.css'))!.text;
  type Correction={id:string;status:string;version:number;data:Record<string,string>};
  let record:Correction|undefined, priorReview:Correction|undefined, staleProof:Correction|undefined, staleVisit=false, failedReads=0, workerTries=0;
  type Actor='assigner'|'worker'|'reviewer'|'unassigned'|'viewer';
  const writes:{actor:Actor;body:unknown}[]=[];
  const rosters:Actor[]=[];
  const seen:Actor[]=[];
  const errors:string[]=[];
  const contexts:Awaited<ReturnType<Browser['newContext']>>[]=[];
  async function open(actor:Actor) {
    const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
    contexts.push(context);
    const page=await context.newPage();
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.origin!==host)return route.abort();
      if(url.pathname==='/fixture/'+actor)return route.fulfill({contentType:'text/html',
        body:'<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main id="root"></main></body></html>'});
      if(!url.pathname.startsWith(routeBase))return route.abort();
      expect(request.headers()['x-tenant-id']).toBe(tenant);
      const method=request.method();
      const isManager=actor==='assigner'||actor==='reviewer';
      if(method==='GET'&&url.pathname===routeBase+'/team'){
        rosters.push(actor);
        if(!isManager)return route.fulfill({status:404,json:{error:'No team access'}});
        return route.fulfill({json:{team:[{id:'worker',name:'Avery Field'},{id:'reviewer',name:'Morgan Review'},...(delivery==='handoff'?[{id:'unassigned',name:'Casey Replacement'}]:[])]}});
      }
      if(method==='GET'&&url.pathname===routeBase){
        seen.push(actor);
        if(actor==='worker'&&failedReads>0){failedReads--;return route.abort('connectionreset');}
        if(!record||(!isManager&&actor!==record.data.assigneeId))return route.fulfill({json:{records:[],capabilities:{manager:isManager}}});
        const delayedProof=actor==='worker'&&staleProof;
        if(delayedProof)staleProof=undefined;
        const visible=delayedProof|| (actor==='reviewer'&&record.status==='verified'?
          delivery==='stale-review'?priorReview!:
          delivery==='wrong-pass'?{...record,data:{...record.data,reinspectionId:'other-pass'}}:record:record);
        return route.fulfill({json:{records:[{...visible,version:staleVisit?visible.version+1:visible.version,canSubmit:actor===visible.data.assigneeId&&visible.status==='assigned'}],capabilities:{manager:isManager}}});
      }
      const body=request.postDataJSON();
      writes.push({actor,body});
      if(method==='POST'&&url.pathname===routeBase&&actor==='assigner'&&!record&&body.action==='assign'){
        expect(body).toEqual({action:'assign',failureId:'failure',assigneeId:'worker',instructions:'Secure the bracket and record the repair.'});
        record={id:'correction',status:'assigned',version:1,data:{projectId:'site-a',failureId:'failure',assigneeId:'worker',due:'2026-12-13',instructions:body.instructions}};
        return route.fulfill({status:201,json:{record}});
      }
      if(method==='PATCH'&&url.pathname===routeBase+'/correction'&&record&&body.expectedVersion===record.version){
        if(delivery==='handoff'&&actor==='assigner'&&body.action==='reassign'&&record.status==='assigned'){
          expect(body).toEqual({action:'reassign',expectedVersion:1,expectedAssigneeId:'worker',assigneeId:'unassigned',
            reason:'The original worker is unavailable.',requestId:expect.stringMatching(/^[a-f0-9-]{36}$/)});
          record={...record,version:2,data:{...record.data,assigneeId:'unassigned',proofBoundary:'reassignment'}};
          return route.fulfill({json:{record}});
        }
        if(actor==='worker'&&body.action==='submit'&&record.status==='assigned'){
          expect(body).toEqual({action:'submit',expectedVersion:1,evidenceId:'proof'});
          workerTries++;
          if(delivery==='untouched'&&workerTries===1){failedReads=2;return route.abort('connectionreset');}
          if(delivery==='stale-proof')staleProof=record;
          record={...record,version:2,status:'submitted',data:{...record.data,evidenceId:'proof',submittedBy:'worker',submittedAt:'2026-12-11T18:00:00Z'}};
          if(delivery==='known'&&workerTries===1){failedReads=1;return route.fulfill({json:{record}});}
          if(delivery==='untouched'||delivery==='stale-proof')return route.fulfill({json:{record}});
          failedReads=2;
          return route.abort('connectionreset');
        }
        if(actor==='reviewer'&&body.action==='verify'&&record.status==='submitted'){
          expect(body).toEqual({action:'verify',expectedVersion:2,reinspectionId:'result'});
          priorReview=record;
          record={...record,version:3,status:'verified',data:{...record.data,reinspectionId:'result',verifiedBy:'reviewer',verifiedAt:'2026-12-12T16:00:00Z'}};
          return route.fulfill({json:{record}});
        }
      }
      return route.fulfill({status:403,json:{error:'Unexpected fixture operation'}});
    });
    await page.goto(host+'/fixture/'+actor);
    await page.addStyleTag({content:css});
    await page.addScriptTag({content:js});
    await expect.poll(()=>seen.includes(actor)).toBe(true);
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth)).toBeLessThanOrEqual(1);
    return page;
  }
  try {
    const manager=await open('assigner');
    const slot=manager.getByRole('region',{name:'Assigned inspection corrections'});
    await slot.getByLabel('Failed inspection visit').selectOption('failure');
    await slot.getByLabel('Accountable team member').selectOption({label:'Avery Field'});
    await slot.getByLabel('Repair instructions').fill('Secure the bracket and record the repair.');
    await slot.getByRole('button',{name:'Assign correction'}).click();
    await expect(slot.getByRole('status')).toHaveText('Correction assigned.');
    await expect(slot.getByText('Assigned to Avery Field')).toBeVisible();
    await expect(slot.getByText('Due 2026-12-13')).toBeVisible();
    await expect(slot.getByRole('button',{name:'Submit repair proof'})).toHaveCount(0);
    await expect(slot.getByRole('button',{name:'Verify repair & reinspection'})).toHaveCount(0);

    if(delivery==='handoff'){
      await slot.getByText('Reassign this correction',{exact:true}).click();
      const form=slot.getByRole('form',{name:'Transfer exact correction'});
      await expect(form.getByRole('option',{name:'Avery Field'})).toHaveCount(0);
      await form.getByLabel('Replacement worker').selectOption({label:'Casey Replacement'});
      await form.getByLabel('Reason for handoff').fill('The original worker is unavailable.');
      await form.getByRole('button',{name:'Confirm reassignment'}).click();
      await expect(slot.getByRole('status')).toHaveText('Correction reassigned. New repair proof is required.');
      await expect(slot.getByText('Assigned to Casey Replacement')).toBeVisible();
      await expect(slot.getByText('Due 2026-12-13')).toBeVisible();
      const oldWorker=await open('worker');
      await expect(oldWorker.getByRole('region',{name:'Assigned inspection corrections'})).toHaveCount(0);
      const nextWorker=await open('unassigned');
      const next=nextWorker.getByRole('region',{name:'Assigned inspection corrections'});
      await expect(next.getByText('Record new evidence after this assignment was transferred.')).toBeVisible();
      await expect(next.getByRole('button',{name:'Submit repair proof'})).toBeVisible();
      await expect(next.getByText('The original worker is unavailable.')).toHaveCount(0);
      await expect(next.getByText('Reassign this correction')).toHaveCount(0);
      expect(writes.map(({actor,body})=>[actor,(body as {action:string}).action])).toEqual([['assigner','assign'],['assigner','reassign']]);
      expect(errors).toEqual([]);
      return;
    }

    for(const actor of ['unassigned','viewer'] as const){
      const page=await open(actor);
      await expect(page.getByRole('region',{name:'Assigned inspection corrections'})).toHaveCount(0);
      await expect(page.getByText('Check a repair file on this device')).toHaveCount(0);
      await expect(page.getByText('Secure the bracket and record the repair.')).toHaveCount(0);
      await expect(page.getByRole('button',{name:/assign correction|submit repair proof|verify repair/i})).toHaveCount(0);
    }

    if(delivery==='reopen')failedReads=1;
    const worker=await open('worker');
    const work=worker.getByRole('region',{name:'Assigned inspection corrections'});
    if(delivery==='reopen'){
      await expect(work.getByRole('alert')).toBeVisible();
      await expect(work.getByRole('button',{name:'Submit repair proof'})).toHaveCount(0);
      const reload=work.getByRole('button',{name:'Reload assigned corrections'});
      await expect(reload).toBeVisible();
      await reload.click();
      await expect(work.getByRole('alert')).toHaveCount(0);
      await expect(work.getByLabel('Your recorded repair reference')).toHaveValue('');
      expect(writes.map(write=>write.actor)).toEqual(['assigner']);
    }
    await expect(work.getByText('Secure the bracket and record the repair.')).toBeVisible();
    await expect(work.getByRole('button',{name:'Assign correction'})).toHaveCount(0);
    await expect(work.getByRole('option',{name:/unrelated repair|private field note/i})).toHaveCount(0);
    await work.getByText('Check a repair file on this device',{exact:true}).click();
    const local=work.getByLabel(/^Local repair file/);
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGO4FCUCAANCAUEjTJGGAAAAAElFTkSuQmCC','base64');
    await local.setInputFiles({name:'synthetic.png',mimeType:'image/png',buffer:png});
    await expect(work.getByRole('status')).toHaveText('Local format check passed. Nothing was uploaded or saved.');
    await expect(work.getByText(/SHA-256:/)).toBeVisible();
    if(delivery==='lost'){
      const reference=work.getByRole('textbox',{name:'Compare with a known SHA-256 (optional)'});
      await reference.fill('abc');
      await expect(work.getByText('Enter all 64 hexadecimal characters.')).toBeVisible();
      await reference.fill('0'.repeat(64));
      await expect(work.getByText(/^Does not match\./)).toBeVisible();
      await reference.fill(createHash('sha256').update(png).digest('hex').toUpperCase());
      await expect(work.getByText(/^Matches the fingerprint you entered\./)).toBeVisible();
      await local.setInputFiles({name:'new-selection.png',mimeType:'image/png',buffer:png});
      await expect(reference).toHaveValue('');
      await expect(work.getByText(/^Matches the fingerprint you entered\./)).toHaveCount(0);
      expect(writes.map(value=>value.actor)).toEqual(['assigner']);
    }
    const photo=work.getByRole('img',{name:'Local preview of repair photo 1'});
    await expect(photo).toHaveCount(0);
    await work.getByRole('button',{name:'Preview photo 1'}).click();
    await expect(photo).toBeVisible();
    await expect.poll(()=>photo.evaluate((element:HTMLImageElement)=>element.naturalWidth)).toBe(1);
    const localUrl=await photo.getAttribute('src');
    expect(localUrl).toMatch(/^blob:/);
    await work.getByRole('button',{name:'Close photo preview'}).click();
    await expect(photo).toHaveCount(0);
    expect(await worker.evaluate(async url=>fetch(url).then(()=>false,()=>true),localUrl!)).toBe(true);
    expect(writes.map(value=>value.actor)).toEqual(['assigner']);
    await local.setInputFiles({name:'synthetic.pdf',mimeType:'application/pdf',buffer:png});
    await expect(work.getByRole('status')).toContainText('does not match a supported type');
    await expect(work.getByText(/SHA-256:/)).toHaveCount(0);
    if(delivery==='lost'){
      const jpeg=Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAADAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJoAjEn/2Q==','base64');
      await local.setInputFiles({name:'synthetic.jpeg',mimeType:'image/jpeg',buffer:jpeg});
      await work.getByRole('button',{name:'Preview photo 1'}).click();
      await expect.poll(()=>photo.evaluate((element:HTMLImageElement)=>element.naturalWidth)).toBe(2);
      await local.setInputFiles([{name:'synthetic.png',mimeType:'image/png',buffer:png},
        {name:'different-name.png',mimeType:'image/png',buffer:png},
        {name:'invalid.pdf',mimeType:'application/pdf',buffer:png}]);
      await expect(work.getByRole('status')).toContainText('Unique supported: 1 · Duplicates: 1 · Not verified: 1');
      await expect(work.getByRole('list',{name:'Local repair file results'})).toContainText('Same contents as file 1');
      await expect(work.getByRole('button',{name:'Preview photo 2'})).toHaveCount(0);
      await expect(work.getByRole('button',{name:'Preview photo 3'})).toHaveCount(0);
      await work.getByRole('button',{name:'Preview photo 1'}).click();
      await expect(photo).toBeVisible();
      await expect(work.getByText('different-name.png',{exact:false})).toHaveCount(0);
      expect(writes.map(value=>value.actor)).toEqual(['assigner']);
    }
    await work.getByText('Check a repair file on this device',{exact:true}).click();
    await expect(work.getByRole('list',{name:'Local repair file results'})).toHaveCount(0);
    await expect(photo).toHaveCount(0);
    const picker=work.getByLabel('Your recorded repair reference');
    if(delivery==='lost'){
      const filter=work.getByRole('searchbox',{name:'Filter repair references'});
      await filter.fill('other repair');
      await expect(picker.locator('option')).toHaveCount(1);
      await expect(work.getByText('No other eligible references match.')).toBeVisible();
      await filter.fill('repair-11');
      await expect(picker.locator('option')).toHaveCount(2);
      await picker.selectOption('proof');
      const review=work.getByRole('region',{name:'Selected repair reference'});
      await expect(review).toContainText('Equipment bracket work sheet');
      await expect(review).toContainText('2026-12-11');
      await filter.fill('torque photo');
      await expect(picker).toHaveValue('proof');
      await expect(picker.locator('option[value="second-proof"]')).toHaveCount(1);
      await expect(review).toContainText('REPAIR-11');
      await work.getByRole('button',{name:'Clear repair filter'}).click();
      await expect(filter).toBeFocused();
      await expect(picker).toHaveValue('proof');
      await work.evaluate(()=>window.dispatchEvent(new Event('fixture-repair-reference-revised')));
      await expect(picker).toHaveValue('');
      await expect(review).toHaveCount(0);
      await expect(work.getByRole('button',{name:'Submit repair proof'})).toBeDisabled();
      await expect(work.getByText('The selected reference changed. Choose the current reference before submitting.')).toBeVisible();
      expect(writes).toHaveLength(1);
    }
    await picker.selectOption('proof');
    const submit=work.getByRole('button',{name:'Submit repair proof'});
    await submit.click();
    const check=work.getByRole('button',{name:'Check saved assignment'});
    await expect(check).toBeEnabled();
    await expect(submit).toBeDisabled();
    expect(workerTries).toBe(1);
    if(delivery==='stale-proof'){
      await expect(work.getByRole('status')).not.toContainText('Proof recorded for manager review.');
      await expect(work.getByRole('status')).toContainText('Saved. Refresh unavailable');
      await check.click();
    }else if(delivery==='known'){
      await expect(work.getByRole('status')).toContainText('Saved. Refresh unavailable');
      await check.click();
    }else{
      await expect(work.getByRole('alert')).toContainText('Could not confirm your submission');
      await check.click();
      await expect(work.getByRole('alert')).toContainText('Could not confirm your submission');
      await expect(submit).toBeDisabled();
      await check.click();
    }
    if(delivery==='untouched'){
      await expect(work.getByRole('status')).toContainText('No recorded submission was found');
      await expect(submit).toBeEnabled();
      expect(workerTries).toBe(1);
      await submit.click();
      await expect(work.getByRole('status')).toHaveText('Proof recorded for manager review. Confirmed from the saved assignment.');
    }else{
      await expect(work.getByRole('status')).toHaveText('Proof recorded for manager review. Confirmed from the saved assignment.');
    }
    await expect(work.getByRole('alert')).toHaveCount(0);
    await expect(work.locator('#construction-record-correction')).toBeFocused();
    await expect(work.getByText(/REPAIR-11/)).toBeVisible();
    await expect(work.getByRole('button',{name:'Verify repair & reinspection'})).toHaveCount(0);
    await expect(work.getByRole('button',{name:'Submit repair proof'})).toHaveCount(0);

    const reviewer=await open('reviewer');
    const review=reviewer.getByRole('region',{name:'Assigned inspection corrections'});
    await expect(review.getByText(/REPAIR-11/)).toBeVisible();
    await expect(review.getByRole('option',{name:/earlier inspection pass|unrelated equipment pass/i})).toHaveCount(0);
    await review.getByLabel('Passing reinspection').selectOption({label:'Equipment bracket reinspected · AUTH-12'});
    await review.getByRole('button',{name:'Verify repair & reinspection'}).click();
    if(delivery==='wrong-pass'||delivery==='stale-review'){
      await expect(review.getByRole('alert')).toContainText('Could not confirm this exact reinspection verification');
      await expect(review.getByRole('status')).toHaveCount(0);
      await expect(review.getByRole('button',{name:'Verify repair & reinspection'})).toBeDisabled();
      await expect(review.getByRole('button',{name:'Open recorded passing visit'})).toHaveCount(0);
      await expect(review.getByLabel('Passing reinspection')).toHaveValue('result');
      expect(writes.map(entry=>entry.actor)).toEqual(['assigner','worker','reviewer']);
      expect(errors).toEqual([]);
      return;
    }
    await expect(review.getByRole('status')).toHaveText('Correction verified against the recorded reinspection.');
    await expect(review.getByText(/verified .*equipment bracket reinspected/i)).toBeVisible();
    await expect(review.getByRole('button',{name:'Verify repair & reinspection'})).toHaveCount(0);
    const openVisit=review.getByRole('button',{name:'Open recorded passing visit',exact:true});
    await expect(openVisit).toBeVisible({timeout:4000});
    await openVisit.click();
    await expect(reviewer.getByRole('heading',{name:'Recorded authority visit AUTH-12'})).toBeFocused();
    staleVisit=true;
    await openVisit.click();
    await expect(review.getByRole('alert')).toContainText('The exact verified correction or visit changed');
    await expect(reviewer.getByRole('heading',{name:'Recorded authority visit AUTH-12'})).not.toBeFocused();
    await expect.poll(()=>reviewer.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth)).toBeLessThanOrEqual(1);
    expect(writes.map(value=>value.actor)).toEqual(delivery==='untouched'?['assigner','worker','worker','reviewer']:['assigner','worker','reviewer']);
    expect(rosters.sort()).toEqual(['assigner','reviewer']);
    expect(errors).toEqual([]);
  }finally{
    await Promise.all(contexts.map(context=>context.close()));
  }
}

test('phone field workflow: manager assignment, assigned worker proof, separate manager verification',async({browser})=>{
  await exercise(browser);
});

test('phone proof: a successful save is not relabeled when refreshing fails',async({browser})=>{await exercise(browser,'known');});
test('phone proof: a fresh unchanged assignment permits only deliberate retry',async({browser})=>{await exercise(browser,'untouched');});

test('Permit manager transfers the exact open correction from a 390px phone',async({browser})=>{await exercise(browser,'handoff');});
test('reopen an assigned proof after an initial connection failure without any write or remembered selection',async({browser})=>{await exercise(browser,'reopen');});

test('verification does not accept a receipt for a different passing visit',async({browser})=>{await exercise(browser,'wrong-pass');});
test('an unchanged verification readback does not claim success or allow repeat writes',async({browser})=>{await exercise(browser,'stale-review');});

test('phone proof: a stale read after a successful save cannot confirm the wrong revision or repeat the write',async({browser})=>{await exercise(browser,'stale-proof');});
