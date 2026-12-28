import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

for(const scenario of ['normal','arrival','candidate changes','candidate filter','wrong decision receipt'] as const)test(scenario==='arrival'?'Phone no-show desk honors exact verified arrival after backup review':
  scenario==='candidate changes'?'Phone no-show desk discards confirmation when a different backup is reviewed':
  scenario==='candidate filter'?'Phone no-show desk finds another adult without approving the previously saved backup':
  scenario==='wrong decision receipt'?'Phone no-show decision needs the exact receipt and never replays on refresh':
  'Phone coordinator saves, reviews and assigns an exact eligible adult backup',async({page})=>{
  const tenantId='fictional-no-show',origin='http://church-no-show.invalid';
  const path='/api/modules/church-ops/industry-operations';
  const base={tenantId,version:1,updatedAt:'2026-12-12T15:00:00Z'};
  let records:Array<Record<string,unknown>>=[
    {...base,id:'service',kind:'service',status:'planned',title:'Sunday Worship',data:{date:'2027-01-17',time:'09:15',location:'Main campus',handoff:''}},
    {...base,id:'absent',kind:'volunteer',status:'active',title:'First Operator',data:{team:'Audio',roleNotes:''}},
    {...base,id:'backup',kind:'volunteer',status:'active',title:'Backup Operator',data:{team:'Audio',roleNotes:''}},
    {...base,id:'other',kind:'volunteer',status:'active',title:'Other Operator',data:{team:scenario==='candidate filter'?'Video':'Audio',roleNotes:''}},
    {...base,id:'slot',kind:'coverage',version:5,status:'confirmed',title:'Sound desk',data:{serviceId:'service',assignment:'First Operator',volunteerId:'absent',handoff:''}},
  ];
  const commands:unknown[]=[];
  let delayDismissalRead=false;
  const result=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Church from './src/components/industry/ChurchOperations';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenantId)});
    createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenantId)}} canWrite />);
  `},bundle:true,write:false,outfile:'church-no-show.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    const method=route.request().method();
    if(url.pathname===path&&method==='GET'){
      if(delayDismissalRead){delayDismissalRead=false;await new Promise(resolve=>setTimeout(resolve,400));}
      return route.fulfill({json:{records,nextCursor:null,capabilities:{manager:true}}});
    }
    if(url.pathname===path&&method==='POST'){
      const command=route.request().postDataJSON();commands.push(command);
      const id=records.some(row=>row.id==='case')?'case2':'case';
      const record={...base,...command,id};records.push(record);return route.fulfill({status:201,json:record});
    }
    if([path+'/case',path+'/case2'].includes(url.pathname)&&method==='PATCH'){
      const id=url.pathname.slice(path.length+1);
      const command=route.request().postDataJSON();commands.push(command);
      const current=records.find(row=>row.id===id)!;
      const next={...current,status:command.status??current.status,version:Number(current.version)+1,
        data:{...current.data as Record<string,unknown>,...command.data}};
      if(scenario==='arrival'&&command.status==='dismissed')delayDismissalRead=true;
      records=records.map(row=>row.id===id?next:command.status==='backup-assigned'&&row.id==='slot'?
        {...row,status:'assigned',version:6,data:{...row.data as Record<string,unknown>,volunteerId:scenario==='candidate filter'?'other':'backup',assignment:scenario==='candidate filter'?'Other Operator':'Backup Operator'}}:row);
      if(scenario==='wrong decision receipt'&&command.status==='backup-assigned')
        return route.fulfill({json:{...next,data:{...next.data,backupVolunteerId:'other'}}});
      return route.fulfill({json:next});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  const js=result.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church no-show fixture script');
  await page.addScriptTag({content:js.text});
  await page.getByText('Private no-show and backup review',{exact:true}).click();
  await page.getByRole('button',{name:'Record no-show case',exact:true}).click();
  await expect(page.getByText('Reported; backup review pending',{exact:false})).toBeVisible();
  await expect(page.getByRole('button',{name:'Review assigning backup',exact:true})).toBeDisabled();
  await page.getByRole('combobox',{name:'Exact backup adult roster entry',exact:true}).selectOption('backup');
  await page.getByRole('button',{name:'Check and save exact backup',exact:true}).click();
  await expect(page.getByText('Reviewed candidate: Backup Operator.',{exact:false})).toBeVisible();
  if(scenario==='arrival'){
    records.push({...base,id:'arrival',kind:'volunteer_attendance',status:'checked_in',title:'Signed exact adult arrival',
      data:{serviceId:'service',serviceDate:'2027-01-17',serviceVersion:'1',coverageId:'slot',coverageVersion:'5',volunteerId:'absent'}});
    await page.reload();
    await page.addScriptTag({content:js.text});
    await page.getByText('Private no-show and backup review',{exact:true}).click();
    await expect(page.getByText(/Dismiss this no-arrival case; its exact adult role/)).toBeVisible();
    await expect(page.getByRole('button',{name:'Review assigning backup',exact:true})).toHaveCount(0);
    await expect(page.getByRole('button',{name:'Review dismissal',exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'Save substitute for confirmation',exact:true})).toHaveCount(0);
    await expect(page.getByRole('button',{name:'Remove assignment',exact:true})).toHaveCount(0);
    await expect(page.getByText('Verified arrival is already recorded for this role. Use the private unavailable-to-serve review if the adult can no longer serve.',{exact:true})).toBeVisible();
    expect(commands).toHaveLength(2);
    await page.getByRole('button',{name:'Review dismissal',exact:true}).click();
    const privateDesk=page.locator('details').filter({has:page.getByText('Private no-show and backup review',{exact:true})});
    const previousDesk=await privateDesk.elementHandle();
    // A verified dismissal deliberately reloads the current records and manager
    // capability. Wait for that read and the replacement desk, not the old open details.
    const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname===path&&response.request().method()==='GET');
    await page.getByRole('button',{name:'Confirm dismissal',exact:true}).click();
    const response=await refreshed;
    expect(response.status()).toBe(200);
    expect((await response.json()).records).toEqual(expect.arrayContaining([expect.objectContaining({id:'case',status:'dismissed',version:3})]));
    await page.waitForFunction(previous=>!previous.isConnected,previousDesk);
    await expect(page.getByRole('button',{name:'Refresh',exact:true})).toBeEnabled();
    await expect(privateDesk).toHaveJSProperty('open',true);
    await expect(privateDesk.getByRole('article',{name:'No-show case case'})).toContainText('Dismissed');
    await expect(page.getByRole('combobox',{name:'Observed category'})).toHaveValue('unable-to-serve');
    await expect(page.locator('select[name=reason] option[value=not-arrived]')).toHaveCount(0);
    await page.getByRole('button',{name:'Record no-show case',exact:true}).click();
    await expect(page.getByRole('article',{name:'No-show case case2'})).toContainText('Unavailable to serve');
    const unable=page.getByRole('article',{name:'No-show case case2'});
    await unable.getByRole('combobox',{name:'Exact backup adult roster entry',exact:true}).selectOption('backup');
    await unable.getByRole('button',{name:'Check and save exact backup',exact:true}).click();
    await unable.getByRole('button',{name:'Review assigning backup',exact:true}).click();
    await unable.getByRole('button',{name:'Confirm backup assignment',exact:true}).click();
    await expect(page.getByText('Awaiting confirmation · Backup Operator',{exact:true})).toBeVisible();
    expect(commands).toHaveLength(6);
    expect(commands[3]).toMatchObject({data:{reason:'unable-to-serve',coverageVersion:'5',absentVolunteerId:'absent'}});
    expect(records.find(row=>row.id==='arrival')).toMatchObject({status:'checked_in',data:{volunteerId:'absent',coverageVersion:'5'}});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
    return;
  }
  await page.getByRole('button',{name:'Review assigning backup',exact:true}).click();
  if(scenario==='candidate filter'){
    const dialog=page.getByRole('region',{name:'Confirm no-show decision'});
    await expect(dialog).toContainText('Backup Operator');
    const search=page.getByRole('searchbox',{name:'Filter active backup adults'});
    const picker=page.getByRole('combobox',{name:'Exact backup adult roster entry',exact:true});
    await search.fill(' video ');
    await expect(picker.getByRole('option')).toHaveText(['No backup selected','Other Operator · Video · other']);
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button',{name:'Review assigning backup',exact:true})).toBeDisabled();
    await expect(page.getByRole('button',{name:'Check and save exact backup',exact:true})).toBeDisabled();
    await picker.selectOption('other');
    await expect(page.getByText('Save the new backup choice before reviewing the assignment.')).toBeVisible();
    expect(commands).toHaveLength(2);
    await page.getByRole('button',{name:'Check and save exact backup',exact:true}).click();
    await expect(page.getByText('Reviewed candidate: Other Operator.',{exact:false})).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await page.getByRole('button',{name:'Review assigning backup',exact:true}).click();
    await expect(dialog).toContainText('Other Operator');
    await expect(dialog).not.toContainText('Backup Operator');
    expect(commands).toHaveLength(3);
    await dialog.getByRole('button',{name:'Confirm backup assignment',exact:true}).click();
    await expect(page.getByText('Awaiting confirmation · Other Operator',{exact:true})).toBeVisible();
    expect(commands.at(-2)).toEqual({expectedVersion:2,data:{backupVolunteerId:'other'}});
    expect(commands.at(-1)).toEqual({expectedVersion:3,status:'backup-assigned'});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
    return;
  }
  if(scenario==='candidate changes'){
    const dialog=page.getByRole('region',{name:'Confirm no-show decision'});
    await page.getByRole('combobox',{name:'Exact backup adult roster entry',exact:true}).selectOption('other');
    await page.getByRole('button',{name:'Check and save exact backup',exact:true}).click();
    await expect(page.getByText('Reviewed candidate: Other Operator.',{exact:false})).toBeVisible();
    await expect(dialog.getByRole('button',{name:'Confirm backup assignment',exact:true})).toHaveCount(0);
    await expect(page.getByText('The reviewed backup or source changed. Open a new confirmation.',{exact:true})).toBeVisible();
    expect(commands).toHaveLength(3);
    await page.getByRole('button',{name:'Review assigning backup',exact:true}).click();
    await expect(dialog).toContainText('Other Operator');
    expect(commands).toHaveLength(3);
    return;
  }
  await page.getByRole('button',{name:'Confirm backup assignment',exact:true}).click();
  if(scenario==='wrong decision receipt'){
    await expect(page.getByText('The exact saved record could not be verified. Refresh before trying again.')).toBeVisible();
    await expect(page.getByText('Awaiting confirmation · Backup Operator',{exact:true})).toHaveCount(0);
    await expect(page.getByRole('button',{name:'Confirm backup assignment',exact:true})).toBeDisabled();
    expect(commands).toHaveLength(3);
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
    await expect(page.getByText('Awaiting confirmation · Backup Operator',{exact:true})).toBeVisible();
    expect(commands).toHaveLength(3);
    return;
  }
  await expect(page.getByText('Awaiting confirmation · Backup Operator',{exact:true})).toBeVisible();
  expect(commands).toEqual([{kind:'church_no_show_case',status:'reported',title:'Private staffed no-show review',data:{
    serviceId:'service',serviceVersion:'1',coverageId:'slot',coverageVersion:'5',absentVolunteerId:'absent',
    reason:'not-arrived',backupVolunteerId:''}},{expectedVersion:1,data:{backupVolunteerId:'backup'}},
  {expectedVersion:2,status:'backup-assigned'}]);
});
