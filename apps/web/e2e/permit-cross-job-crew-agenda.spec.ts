import {readFile} from 'node:fs/promises';
import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const {build}=req('esbuild') as typeof import('esbuild');

test('phone manager sees crew appointments across jobs for one exact UTC day',async({page})=>{
  const origin='http://127.0.0.1:42631',tenant='crew-agenda-fixture';
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import ConstructionOperations from './src/components/industry/ConstructionOperations';
    localStorage.setItem('activeTenantId','${tenant}');
    createRoot(document.getElementById('root')!).render(<ConstructionOperations tenantId="${tenant}" canWrite={true}/>);
  `},bundle:true,write:false,outfile:'cross-job-agenda.js',platform:'browser',format:'iife',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const reads:string[]=[];let canManage=true,changed=false;
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',
      body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(request.method()==='GET'&&request.resourceType()==='image'&&url.pathname==='/app-brand/permit-warranty-thumbnail.webp')
      return route.fulfill({path:resolve(web,'public',url.pathname.slice(1))});
    expect(request.method()).toBe('GET');
    expect(request.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname==='/api/modules/permit-warranty/industry-operations')
      return route.fulfill({json:{records:[],nextCursor:null,capabilities:{manager:canManage}}});
    expect(url.pathname).toBe('/api/modules/permit-warranty/crew-agenda');
    const day=url.searchParams.get('date');
    expect(day).not.toBeNull();
    reads.push(day!);
    if(day==='2027-04-04')return route.fulfill({json:{date:'2027-04-03',unverified:0,appointments:[]}});
    return route.fulfill({json:{date:day,unverified:changed?2:1,appointments:[
      {project:'Warehouse',milestone:'Overnight cable run',worker:'Crew A',status:'acknowledged',
        startsAt:'2027-04-02T23:00:00.000Z',endsAt:'2027-04-03T02:00:00.000Z'},
      {project:'Clinic',milestone:'Air handler',worker:'Crew B',status:'field_blocked',
        startsAt:'2027-04-03T10:00:00.000Z',endsAt:'2027-04-03T12:00:00.000Z'},
      {project:'Library',milestone:'Inspect landing',worker:null,status:'scheduled',
        startsAt:'2027-04-03T12:00:00.000Z',endsAt:'2027-04-03T13:00:00.000Z'},
    ]}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  async function mount(){
    await page.addStyleTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.css'))!.text});
    await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  }
  await mount();
  await page.getByRole('button',{name:'Crew across jobs'}).click({timeout:6000});
  const agenda=page.getByRole('region',{name:'Crew across jobs'});
  const day=agenda.getByLabel('Crew date (UTC)');
  await day.fill('2027-04-03');
  await agenda.getByRole('button',{name:'Load crew agenda'}).click();
  await expect(agenda).toContainText('Warehouse');
  await expect(agenda).toContainText('Overnight cable run');
  await expect(agenda).toContainText('Timeline window: 00:00–24:00 UTC.');
  await expect(agenda).toContainText('In this window: 00:00–02:00 UTC · Starts before window');
  await expect(agenda).toContainText('Clinic');
  await expect(agenda).toContainText('Field blocked');
  await expect(agenda).toContainText('Assignee no longer verified');
  await expect(agenda).toContainText('1 saved appointment could not be verified');
  const triage=agenda.getByRole('checkbox',{name:'Show only appointments needing review'});
  await expect(triage).toBeVisible({timeout:3500});
  await triage.check();
  await expect(agenda).toContainText('2 of 3 verified appointments need review');
  await expect(agenda).not.toContainText('Warehouse');
  await expect(agenda).toContainText('Clinic');
  await expect(agenda).toContainText('Library');
  await expect(agenda).toContainText('1 saved appointment could not be verified');
  expect(reads).toEqual(['2027-04-03']);
  await triage.uncheck();
  await expect(agenda).toContainText('Warehouse');

  const assignee=agenda.getByRole('combobox',{name:'Recorded assignee label'});
  await assignee.selectOption('label:Crew B');
  await expect(agenda).toContainText('1 of 3 verified appointments match these filters.');
  await expect(agenda).toContainText('Clinic · Air handler');
  await expect(agenda).not.toContainText('Warehouse');
  await expect(agenda).not.toContainText('Library');
  await expect(agenda).toContainText('1 saved appointment could not be verified');
  await assignee.selectOption('unverified');
  await expect(agenda).toContainText('Library · Inspect landing');
  await expect(agenda).not.toContainText('Clinic');
  await assignee.selectOption('all');
  await expect(agenda).toContainText('Warehouse');
  expect(reads).toEqual(['2027-04-03']);

  const quickFind=agenda.getByRole('searchbox',{name:'Find a project or milestone'});
  await quickFind.fill('  cLiNiC   air ');
  await expect(agenda).toContainText('1 of 3 verified appointments match these filters.');
  await expect(agenda).toContainText('Clinic · Air handler');
  await expect(agenda).not.toContainText('Warehouse');
  await expect(agenda).not.toContainText('Library');
  await expect(agenda).toContainText('1 saved appointment could not be verified');
  await quickFind.fill('Crew B');
  await expect(agenda).toContainText('No verified appointments match these filters.');
  await expect(agenda.getByRole('button',{name:'Download verified crew handoff'})).toHaveCount(0);
  await agenda.getByRole('button',{name:'Clear project or milestone search'}).click();
  await expect(quickFind).toBeFocused();
  await expect(agenda).toContainText('Warehouse');
  expect(reads).toEqual(['2027-04-03']);

  const shift=agenda.getByRole('group',{name:'Filter agenda by UTC shift'});
  await expect(shift).toBeVisible({timeout:3000});
  const shiftStart=shift.getByLabel('Shift start (UTC)');
  const shiftEnd=shift.getByLabel('Shift end (UTC)');
  await shiftStart.fill('01:30');
  await expect(agenda).toContainText('Enter both shift times.');
  await shiftEnd.fill('02:00');
  await expect(agenda).toContainText('Timeline window: 01:30–02:00 UTC.');
  await expect(agenda).toContainText('In this window: 01:30–02:00 UTC · Starts before window');
  await expect(agenda).toContainText('Warehouse');
  await expect(agenda).not.toContainText('Clinic');
  await expect(agenda).not.toContainText('Library');
  await expect(agenda).toContainText('1 of 3 verified appointments match these filters.');
  await expect(agenda).toContainText('1 saved appointment could not be verified');
  await shiftStart.fill('02:00');
  await expect(agenda).toContainText('Shift end must be after shift start');
  await expect(agenda).not.toContainText('Warehouse');
  await shiftEnd.fill('10:00');
  await expect(agenda).toContainText('No verified appointments match these filters.');
  await expect(agenda).not.toContainText('Clinic');
  await shiftStart.fill('09:00');
  await shiftEnd.fill('11:00');
  await expect(agenda).toContainText('In this window: 10:00–11:00 UTC · Continues after window');
  await triage.check();
  await expect(agenda).toContainText('Clinic');
  await expect(agenda).not.toContainText('Library');
  await shiftStart.fill('12:00');
  await shift.getByLabel('End at midnight after this date').check();
  await expect(shiftEnd).toBeDisabled();
  await expect(agenda).toContainText('Library');
  await expect(agenda).not.toContainText('Clinic');
  await shift.getByRole('button',{name:'Clear shift times'}).click();
  await expect(agenda).toContainText('Library');
  expect(reads).toEqual(['2027-04-03']);
  await quickFind.fill('clinic air');
  await assignee.selectOption('label:Crew A');
  await expect(agenda).toContainText('No verified appointments match these filters.');
  await assignee.selectOption('label:Crew B');
  await expect(agenda).toContainText('Clinic · Air handler');
  await expect(agenda).not.toContainText('Library');
  await shiftStart.fill('09:00');
  await shiftEnd.fill('11:00');
  const handoff=agenda.getByRole('button',{name:'Download verified crew handoff',exact:true});
  await expect(handoff).toBeVisible({timeout:3500});
  const download=page.waitForEvent('download');
  await handoff.click();
  const file=await download;
  expect(file.suggestedFilename()).toBe('crew-handoff-2027-04-03-utc.txt');
  const contents=await readFile((await file.path())!,'utf8');
  expect(contents).toContain('Review only: yes');
  expect(contents).toContain('Recorded assignee filter applied: yes');
  expect(contents).toContain('Clinic · Air handler');
  expect(contents).toContain('Window: 2027-04-03 09:00 to 2027-04-03 11:00 UTC');
  expect(contents).toContain('Recorded appointment: 2027-04-03 10:00 to 2027-04-03 12:00 UTC');
  expect(contents).toContain('Within this handoff window: 2027-04-03 10:00 to 2027-04-03 11:00 UTC · Continues after window');
  expect(contents).toContain('Unverified on the whole day: 1');
  expect(contents).not.toMatch(/Warehouse|Library|Crew A|Crew B|clinic air/);
  changed=true;
  let laterDownloads=0;
  page.on('download',()=>{laterDownloads++;});
  await handoff.click();
  await expect(agenda.getByRole('alert')).toContainText('Crew agenda changed');
  await expect(agenda).not.toContainText('Clinic');
  expect(laterDownloads).toBe(0);
  expect(reads).toEqual(['2027-04-03','2027-04-03','2027-04-03']);

  await agenda.getByRole('button',{name:'Load next UTC day',exact:true}).click({timeout:3500});
  await expect(day).toHaveValue('2027-04-04');
  await expect(agenda).not.toContainText('Warehouse');
  await expect(agenda.getByRole('alert')).toContainText('This agenda does not match the selected day');
  await expect(agenda).not.toContainText('Clinic');
  expect(reads).toEqual(['2027-04-03','2027-04-03','2027-04-03','2027-04-04']);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await agenda.getByRole('button',{name:'Load previous UTC day',exact:true}).click();
  await expect(day).toHaveValue('2027-04-03');
  await expect(agenda).toContainText('Warehouse');
  await expect(agenda.getByRole('checkbox',{name:'Show only appointments needing review'})).not.toBeChecked();
  await expect(assignee).toHaveValue('all');
  expect(reads.at(-1)).toBe('2027-04-03');
  canManage=false;
  await page.reload();await mount();
  await expect(page.getByText('Loading project records…')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Crew across jobs'})).toHaveCount(0);
  expect(reads).toHaveLength(5);
});
