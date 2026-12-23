import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const {build}=req('esbuild') as typeof import('esbuild');
for(const manager of [true,false]){
  test('390px punch handoff '+(manager?'uses only the exact active assignment and keeps history':'is not an option for an assigned worker'),async({page})=>{
    const origin='http://127.0.0.1:42619',tenant='synthetic-punch',base='/api/modules/permit-warranty/projects/job-a';
    const current={id:'punch-a',title:'Seal the north frame',version:6,status:'rework',data:{projectId:'job-a',location:'North',trade:'Trim',
      instructions:'Use recessed fitting.',beforeReference:'BEFORE-1',beforeObserved:'2026-12-11',reviewNote:'Correct the edge.',
      assigneeId:'current-worker',beforeEvidenceId:'evidence-a'},canSubmit:!manager,canAccept:false,canReassign:manager,reviewHistory:[]};
    const locked={...current,id:'punch-ready',title:'Review already submitted item',status:'ready',canReassign:false,canSubmit:false};
    const result=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';import {createRoot} from 'react-dom/client';
      import {ConstructionPunchList as Desk} from './src/components/industry/ConstructionPunchList';
      localStorage.setItem('activeTenantId','${tenant}');
      createRoot(document.getElementById('root')!).render(<Desk tenantId="${tenant}" projectId="job-a" canManage={${manager}} canWrite={true} evidence={[]} focusId={${manager?'undefined':"'punch-a'"}}/>);
    `},bundle:true,write:false,outfile:'permit-punch.js',format:'iife',platform:'browser',jsx:'automatic',
      define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
      alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
    const writes:unknown[]=[];
    let assigned=false,listReads=0;
    let respondToAssignment!:()=>void;
    const assignmentResponse=new Promise<void>(resolve=>{respondToAssignment=resolve;});
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
      expect(request.headers()['x-tenant-id']).toBe(tenant);
      if(url.pathname===base+'/inspection-corrections/team'){
        expect(manager).toBe(true);
        return route.fulfill({json:{team:[{id:'current-worker',name:'Current worker'},{id:'next-worker',name:'Replacement worker'}]}});
      }
      if(url.pathname===base+'/punch-list'&&request.method()==='GET'){
        listReads++;
        if(assigned&&listReads===2)return route.fulfill({status:503,json:{error:'Temporary read failure'}});
        const item=assigned?{...current,version:7,data:{...current.data,assigneeId:'next-worker',lastHandoffId:'known-history'},
          handoffs:[{id:'known-history',recordedAt:'2026-12-12T18:01:00Z',oldAssigneeId:'current-worker',newAssigneeId:'next-worker',reason:'Crew changed this morning'}]}:current;
        return route.fulfill({json:{records:[item,locked]}});
      }
      if(url.pathname===base+'/punch-list/punch-a'&&request.method()==='PATCH'&&manager){
        writes.push(request.postDataJSON());await assignmentResponse;assigned=true;
        return route.abort('connectionreset');
      }
      throw new Error('Unexpected action '+request.method()+' '+url.pathname);
    });
    await page.setViewportSize({width:390,height:844});await page.goto(origin);
    await page.addScriptTag({content:result.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
    const desk=page.getByRole('region',{name:'Field punch list',exact:true});
    await expect(desk.getByRole('heading',{name:'Seal the north frame · Returned for rework'})).toBeVisible();
    if(!manager){
      await expect(desk.getByText('Reassign open punch work',{exact:true})).toHaveCount(0);
      const linked=desk.getByRole('heading',{name:'Seal the north frame · Returned for rework'});
      await expect(linked).toBeFocused();
      await desk.getByRole('searchbox',{name:'Find loaded punch items'}).fill('does not match');
      await expect(linked).toBeVisible();
      await expect(desk.getByText('No loaded punch items match this search and stage.')).toBeVisible();
      await desk.getByRole('button',{name:'Clear punch search'}).click();
      await expect(desk.getByRole('searchbox',{name:'Find loaded punch items'})).toBeFocused();
      await desk.getByLabel('Filter loaded punch items').selectOption('accepted');
      await expect(linked).toBeVisible();
      await expect(desk.getByText(/The linked item also stays visible/)).toBeVisible();
      expect(listReads).toBe(1);
      expect(writes).toEqual([]);return;
    }
    await expect(desk.getByText('Reassign open punch work',{exact:true})).toHaveCount(1);
    await desk.getByText('Reassign open punch work',{exact:true}).click();
    const replacement=desk.getByRole('combobox',{name:'Replacement worker',exact:true});
    await expect(replacement.getByRole('option',{name:'Current worker'})).toHaveCount(0);
    await replacement.selectOption('next-worker');
    const reason=desk.getByLabel('Why this assignment is changing');
    await reason.fill('Crew changed this morning');
    const search=desk.getByRole('searchbox',{name:'Find loaded punch items'});
    await search.fill('NORTH   trim Current worker');
    await expect(reason).toBeVisible();
    await search.fill('recessed fitting');
    await expect(desk.getByText('No loaded punch items match this search and stage.')).toBeVisible();
    await expect(reason).toBeHidden();
    await search.fill('current-worker');
    await expect(desk.getByText('No loaded punch items match this search and stage.')).toBeVisible();
    await desk.getByRole('button',{name:'Clear punch search'}).click();
    await expect(search).toBeFocused();
    await expect(reason).toHaveValue('Crew changed this morning');
    await expect(replacement).toHaveValue('next-worker');
    const filter=desk.getByLabel('Filter loaded punch items');
    await filter.selectOption('ready',{timeout:2000});
    await expect(desk.getByRole('heading',{name:'Seal the north frame · Returned for rework'})).toHaveCount(0);
    await expect(desk.getByRole('heading',{name:'Review already submitted item · Ready for acceptance'})).toBeVisible();
    await filter.selectOption('accepted');
    await expect(desk.getByText('No loaded punch items match this filter.')).toBeVisible();
    await filter.selectOption('active');
    await expect(reason).toHaveValue('Crew changed this morning');
    await expect(replacement).toHaveValue('next-worker');
    expect(listReads).toBe(1);
    expect(writes).toEqual([]);
    await desk.getByRole('button',{name:'Confirm exact new assignment'}).click();
    await expect(search).toBeDisabled();
    respondToAssignment();
    await expect(desk.getByRole('alert')).toContainText('update is unconfirmed');
    await expect(desk.getByRole('status')).toHaveCount(0);
    await expect(search).toBeDisabled();
    await desk.getByRole('button',{name:'Reload current punch list to confirm'}).click();
    await expect(search).toBeEnabled();
    await expect(desk.getByRole('status')).toHaveText('Punch work reassigned. The new worker must record fresh after-work proof.');
    await expect(desk.getByText(/Assigned to Replacement worker/)).toBeVisible();
    await desk.getByText('Assignment history (1)',{exact:true}).click();
    await expect(desk.getByText('Current worker → Replacement worker',{exact:true})).toBeVisible();
    expect(writes).toEqual([{action:'reassign',expectedVersion:6,expectedAssigneeId:'current-worker',assigneeId:'next-worker',reason:'Crew changed this morning'}]);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
}
