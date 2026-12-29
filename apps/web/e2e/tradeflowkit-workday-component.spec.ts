import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';

const web = resolve(import.meta.dirname, '..');
let script: string;
let css: string;

test.use({ timezoneId: 'America/New_York' });

test.beforeAll(async () => {
  const result = await build({
    stdin: { resolveDir: web, loader: 'tsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import Operations from './src/components/module-shells/TradeFlowKitOperations';
      createRoot(document.querySelector('main')).render(<Operations tenantKey="fixture" canWrite={location.hash !== '#read-only'} canManage={false} view={location.hash.startsWith('#jobs') ? 'jobs' : 'dashboard'} highlightedAttachmentId={location.hash === '#jobs-file' ? 'proof-demo' : undefined} routePrefix="/trade"/>);
    ` },
    bundle: true, write: false, outdir: resolve(web, 'test-results/fixture'),
    jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'workday-fixture', setup(plugin) {
      plugin.onResolve({ filter: /^@\/lib\/auth$|^next\/link$|^\.\/OutcomeWorkflowAction$/ }, args => ({ path: args.path, namespace: 'fixture' }));
      plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, args => {
        if (args.path === 'next/link') return { contents: 'export default function Link(props){return <a {...props}/>}', loader: 'jsx', resolveDir: web };
        if (args.path === './OutcomeWorkflowAction') return { contents: 'export default function UnusedOutcome(){return null}' };
        return { contents: `
          let revenueReads = location.hash === '#empty-workspace' ? 1 : 0;
          let editableJob = {id:'late-site',customerId:'customer-1',number:14,title:'Unit 4 inspection',description:'Inspection',status:'done',priority:'normal',version:4,scheduledStart:'2026-12-06T12:00:35.000Z',scheduledEnd:'2026-12-06T13:00:45.000Z'};
          let editableTask = {id:'task-calendar',jobId:'late-site',title:'Confirm site access',description:null,status:'todo',priority:'normal',dueAt:'2026-12-06T00:00:00.000Z',version:4};
          export const getActiveTenantId=()=> 'fixture'; export const moduleShellApi={tradeflowkit:{
            updateJob: async (id,input) => {
              const requests = window.fixtureJobWrites ??= [];
              requests.push(JSON.parse(JSON.stringify({id,input})));
              if(requests.length===1) return {...editableJob,...input,id:'different-job',version:5};
              editableJob={...editableJob,...input,version:editableJob.version+1};
              return editableJob;
            },
            updateTask: async (id, input) => {
              const requests = window.fixtureTaskRequests ??= [];
              requests.push(JSON.parse(JSON.stringify({id,input})));
              if (requests.length === 1) return {...editableTask, id:'different-task', version:5};
              editableTask = {...editableTask,...input,version:5};
              return editableTask;
            },
            operations: async (filters={}) => {
              if (location.hash === '#jobs-filter') {
                (window.fixtureJobReads ??= []).push(JSON.parse(JSON.stringify(filters)));
                if(filters.search==='unavailable')throw new Error('Jobs could not be loaded.');
              }
              return location.hash === '#empty-workspace' || (location.hash === '#jobs-filter' && (filters.search || filters.status)) ? ({ jobs:[], tasks:[], payments:[], settings:null, metrics:{leads:0,jobs:0,tasks:0,completed_tasks:0,invoiced_cents:'0',collected_cents:'0',outstanding_cents:'0'}, pagination:{limit:50,offset:0,returned:0} }) : ({
              jobs:[
                location.hash === '#jobs-appointment' ? editableJob : {id:'late-site',title:'Unit 4 inspection',status:'scheduled',scheduledStart:'2026-12-06T12:00:00.000Z'},
                {id:'next-site',title:'Unit 7 installation',status:'scheduled',scheduledStart:'2026-12-06T17:00:00.000Z'},
                {id:'canceled-site',title:'Canceled site visit',status:'canceled',scheduledStart:'2026-12-06T16:00:00.000Z'},
                {id:'tomorrow-site',title:'Next-day visit',status:'scheduled',scheduledStart:'2026-12-07T17:00:00.000Z'}
              ], payments:[], settings:null,
              tasks:location.hash === '#jobs-clear-due' ? [editableTask] : [{id:'permit',jobId:'roof',title:'Confirm the permit',jobTitle:'Roof inspection',status:'blocked',priority:'urgent',dueAt:'2026-08-15T12:00:00.000Z'}],
              metrics:{leads:1,jobs:1,tasks:1,completed_tasks:0,invoiced_cents:'80000',collected_cents:'0',outstanding_cents:'80000'},
              pagination:{limit:50,offset:0,returned:1}
            });},
            savedViews: async () => ({savedViews:[]}),
            revenue: async () => {
              if (++revenueReads === 1) throw new Error('Synthetic revenue outage');
              if (location.hash === '#empty-workspace') return {customers:[],jobs:[],quotes:[],invoices:[]};
              return {customers:[],jobs:[],quotes:[],invoices:[{id:'open',number:42,status:'sent',dueDate:'2026-08-20T00:00:00.000Z',balanceCents:80000}]};
            }
          }};
        `};
      });
    } }],
  });
  script = result.outputFiles.find(file => file.path.endsWith('.js'))!.text;
  css = result.outputFiles.find(file => file.path.endsWith('.css'))!.text;
});

test('delivery work remains available during revenue outage and billing priorities return after retry', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(new Date('2026-12-06T14:00:00.000Z'));
  await page.setContent('<main></main>');
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: script });
  const brief = page.getByTestId('tradeflowkit-workday-brief');
  await expect(page.getByTestId('tradeflowkit-revenue-unavailable')).toBeVisible();
  await expect(brief.getByRole('link', { name: /Confirm the permit/ })).toHaveAttribute('href', '/trade/tasks/permit');
  const indicators = brief.getByTestId('tradeflowkit-workday-indicators');
  await expect(indicators).not.toHaveAttribute('open');
  await expect(brief.getByText('Delivery blockers')).not.toBeVisible();
  await indicators.getByText('Workday indicators', { exact: true }).click();
  await expect(brief.getByText('Delivery blockers')).toBeVisible();
  await indicators.getByText('Workday indicators', { exact: true }).click();
  await expect(brief.getByRole('link', { name: /Review scheduled start.*Unit 4 inspection/ })).toHaveAttribute('href', '/trade/jobs/late-site');
  await expect(brief.getByRole('link', { name: /Unit 7 installation/ })).toHaveAttribute('href', '/trade/jobs/next-site');
  await expect(brief.getByText(/Canceled site visit|Next-day visit/)).toHaveCount(0);
  await expect(brief.getByText('Cash waiting')).toHaveCount(0);
  await expect(page.getByText('Outstanding', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('tradeflowkit-delivery-fallback-mobile.png'), fullPage: true });
  await brief.getByRole('link', { name: /Confirm the permit/ }).screenshot({ path: test.info().outputPath('workday-guide-blocker.png') });
  await page.getByTestId('tradeflowkit-revenue-unavailable').screenshot({ path: test.info().outputPath('workday-guide-finance-unavailable.png') });
  await page.getByRole('button', { name: 'Retry financial data' }).click();
  await expect(page.getByTestId('tradeflowkit-revenue-unavailable')).toHaveCount(0);
  await expect(brief.getByRole('link', { name: /Invoice #42 is overdue/ })).toHaveAttribute('href', '/trade/invoices/open');
  await expect(brief.getByRole('link', { name: /Confirm the permit/ })).toBeVisible();
  await brief.getByRole('link', { name: /Invoice #42 is overdue/ }).screenshot({ path: test.info().outputPath('workday-guide-finance-restored.png') });
  await indicators.getByText('Workday indicators', { exact: true }).click();
  await expect(brief.getByText('Cash waiting')).toBeVisible();
});

for (const width of [390, 1280]) {
  test(`priorities lead without hiding delivery links or overflowing at ${width}px`, async ({page}) => {
    await page.setViewportSize({width, height: 844});
    await page.clock.setFixedTime(new Date('2026-12-06T14:00:00.000Z'));
    await page.setContent('<main></main>');
    await page.addStyleTag({content: css});
    await page.addScriptTag({content: script});
    const brief = page.getByTestId('tradeflowkit-workday-brief');
    const nextActions = brief.getByRole('list', {name: 'Ranked next actions'});
    const indicators = brief.getByTestId('tradeflowkit-workday-indicators');
    await expect(nextActions.getByRole('link', {name: /Confirm the permit/})).toBeVisible();
    await expect(indicators).not.toHaveAttribute('open');
    expect((await nextActions.boundingBox())!.y).toBeLessThan((await indicators.boundingBox())!.y);
    const action = brief.getByRole('link', {name: 'Open top delivery priority'});
    const actionBounds = (await action.boundingBox())!;
    const headerBounds = (await brief.locator('header').boundingBox())!;
    expect(actionBounds.x + actionBounds.width).toBeLessThanOrEqual(headerBounds.x + headerBounds.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await indicators.locator('summary').focus();
    await page.keyboard.press('Enter');
    await expect(indicators).toHaveAttribute('open', '');
    await expect(indicators.getByText('Delivery blockers')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(indicators).not.toHaveAttribute('open');
    await page.screenshot({path: test.info().outputPath(`tradeflowkit-workday-${width}.png`), fullPage: true});
  });
}

test('the workday guide is optional, keyboard-openable, and loads three real screenshots on demand', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(new Date('2026-12-06T14:00:00.000Z'));
  await page.route('https://tradeflow-guide.test/', route => route.fulfill({ body: '<main></main>', contentType: 'text/html' }));
  const imageRequests: string[] = [];
  await page.route('https://tradeflow-guide.test/media/operatoros/workflows/tradeflowkit/*', async route => {
    const filename = new URL(route.request().url()).pathname.split('/').at(-1)!;
    imageRequests.push(filename);
    await route.fulfill({ body: await readFile(resolve(web, 'public/media/operatoros/workflows/tradeflowkit', filename)), contentType: 'image/webp' });
  });
  await page.goto('https://tradeflow-guide.test/#read-only');
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: script });

  const brief = page.getByTestId('tradeflowkit-workday-brief');
  const priorities = brief.getByRole('list', { name: 'Ranked next actions' });
  const guide = brief.getByTestId('tradeflowkit-workday-guide');
  const summary = guide.locator('summary');
  await expect(priorities.getByRole('link', { name: /Confirm the permit/ })).toHaveAttribute('href', '/trade/tasks/permit');
  const cta = (await brief.getByRole('link', { name: 'Open top delivery priority' }).boundingBox())!;
  expect(cta.y + cta.height).toBeLessThan(844);
  await expect(guide).not.toHaveAttribute('open');
  await expect(guide.locator('img')).toHaveCount(0);
  expect(imageRequests).toEqual([]);
  expect((await guide.boundingBox())!.y).toBeGreaterThan((await priorities.boundingBox())!.y);

  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(guide).toHaveAttribute('open', '');
  await expect(summary).toBeFocused();
  await expect(guide.getByText('Synthetic practice records', { exact: true })).toBeVisible();
  await expect(guide.getByText('Retry financial data', { exact: true })).toBeVisible();
  const images = guide.locator('img');
  await expect(images).toHaveCount(3);
  for (const image of await images.all()) {
    await image.scrollIntoViewIfNeeded();
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  }
  expect(imageRequests.sort()).toEqual(['blocker.webp', 'finance-restored.webp', 'finance-unavailable.webp']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(guide).not.toHaveAttribute('open');
  await expect(guide.getByRole('button')).toHaveCount(0);
  await expect(guide.getByRole('link')).toHaveCount(0);
  await expect(page.getByTestId('tradeflowkit-revenue-unavailable')).toBeVisible();
  await page.route('https://tradeflow-guide.test/trade/tasks/permit', route => {
    expect(route.request().method()).toBe('GET');
    return route.fulfill({ body: 'Read-only route fixture', contentType: 'text/plain' });
  });
  await priorities.getByRole('link', { name: /Confirm the permit/ }).click();
  await expect(page).toHaveURL('https://tradeflow-guide.test/trade/tasks/permit');
});

test('new workspace puts its first paid-step CTA above the fixed mobile navigation and Refresh', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('https://tradeflow-fold.test/', route => route.fulfill({
    body: '<body style="margin:0"><div style="height:496px"></div><main style="margin:16px 14px 0"></main><nav aria-label="TradeFlowKit mobile navigation" style="position:fixed;bottom:0;height:64px;width:100%"></nav></body>',
    contentType: 'text/html',
  }));
  await page.goto('https://tradeflow-fold.test/#empty-workspace');
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: script });
  const action = page.getByRole('link', { name: 'Add or import customers' });
  await expect(action).toHaveAttribute('href', '/trade/customers');
  const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
  await expect(refresh).toHaveCount(1);
  const cta = (await action.boundingBox())!;
  const nav = (await page.getByRole('navigation').boundingBox())!;
  expect(cta.y + cta.height).toBeLessThanOrEqual(nav.y);
  expect((await refresh.boundingBox())!.y).toBeGreaterThan(cta.y + cta.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});


async function mountJobs(page: import('@playwright/test').Page, hash: string, useDefaultAttachments = true) {
  await page.setViewportSize({width:390,height:844});
  await page.route('https://tradeflow-jobs.test/**', route => new URL(route.request().url()).pathname.startsWith('/api/')
    ? route.fallback()
    : route.fulfill({body: '<meta name="viewport" content="width=device-width"><main></main>',contentType: 'text/html'}));
  if (useDefaultAttachments) await page.route('https://tradeflow-jobs.test/api/modules/tradeflowkit/jobs/*/attachments', route => route.fulfill({
    json: {attachments: route.request().url().includes('late-site') ? [{id:'proof-demo',originalName:'Inspection proof.pdf',sizeBytes:1234,detectedMimeType:'application/pdf',scanStatus:'clean'}] : []},
  }));
  await page.goto('https://tradeflow-jobs.test/'+hash);
  await page.addStyleTag({content: css});
  await page.addScriptTag({content: script});
  await expect(page.getByTestId('tradeflowkit-job-late-site')).toBeVisible();
}

test('jobs lead with work steps and keep a draft with its original job', async ({page}) => {
  await mountJobs(page,'#jobs');
  const steps = page.getByRole('region',{name:'Work steps'});
  const files = page.getByTestId('tradeflowkit-job-attachments');
  expect((await steps.boundingBox())!.y).toBeLessThan((await files.boundingBox())!.y);
  const tools = page.getByTestId('tradeflowkit-job-totals-and-exports').locator('summary');
  await expect(page.getByRole('link',{name:'Customers CSV'})).not.toBeVisible();
  await tools.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('link',{name:'Customers CSV'})).toHaveAttribute('href','/api/modules/tradeflowkit/exports/customers.csv');
  await expect(page.getByRole('link',{name:'Customers CSV'})).toBeVisible();
  await page.getByLabel('New task title').fill('Check the Unit 4 permit');
  await page.getByLabel('Task priority').selectOption('urgent');
  await page.getByRole('button',{name:/Unit 7 installation/}).click();
  await expect(page.getByLabel('New task title')).toHaveValue('');
  await expect(page.getByLabel('Task priority')).toHaveValue('normal');
  await expect(page.getByRole('button',{name:'Add task'})).toBeDisabled();
  await page.getByRole('button',{name:/Unit 4 inspection/}).click();
  await expect(page.getByLabel('New task title')).toHaveValue('Check the Unit 4 permit');
  await expect(page.getByLabel('Task priority')).toHaveValue('urgent');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('a proof-file handoff puts the highlighted job file before work steps', async ({page}) => {
  await mountJobs(page,'#jobs-file');
  const file = page.locator('#tradeflowkit-attachment-proof-demo');
  await expect(file).toHaveAttribute('aria-current','true');
  await expect(file.getByText('Inspection proof.pdf')).toBeVisible();
  const steps = page.getByRole('region',{name:'Work steps'});
  const stepNode = await steps.elementHandle();
  // Read both positions in one browser turn while the deep link scrolls.
  expect(await file.evaluate((node, workSteps) =>
    node.getBoundingClientRect().top < workSteps.getBoundingClientRect().top, stepNode)).toBe(true);
});


test('job-file recovery rechecks the same job after a failed handoff without refreshing its work', async ({page}) => {
  const reads: string[] = [];
  await page.route('https://tradeflow-jobs.test/api/modules/tradeflowkit/jobs/*/attachments', route => {
    expect(route.request().method()).toBe('GET');
    expect(route.request().headers()['x-tenant-id']).toBe('fixture');
    reads.push(new URL(route.request().url()).pathname);
    if (reads.length === 1) return route.fulfill({status: 503, json: {error: 'Job file service unavailable.'}});
    return route.fulfill({json: {attachments: [{id:'proof-demo',originalName:'Inspection proof.pdf',sizeBytes:1234,detectedMimeType:'application/pdf',scanStatus:'clean'}]}});
  });
  await mountJobs(page,'#jobs-file',false);
  const files = page.getByTestId('tradeflowkit-job-attachments');
  await expect(files.getByRole('alert')).toContainText('Job file service unavailable.');
  await expect(files.getByText(/requested file is not attached/)).toHaveCount(0);
  await page.getByLabel('New task title').fill('Call the inspector');
  await files.getByRole('button',{name:'Retry job files'}).click();
  await expect(files.locator('[aria-current=true]')).toContainText('Inspection proof.pdf');
  await expect(page.getByLabel('New task title')).toHaveValue('Call the inspector');
  expect(reads).toEqual(Array(2).fill('/api/modules/tradeflowkit/jobs/late-site/attachments'));
});

test('an exact proof link reports unavailability when a successful job file list is empty', async ({page}) => {
  await page.route('https://tradeflow-jobs.test/api/modules/tradeflowkit/jobs/*/attachments', route => route.fulfill({json: {attachments:[]}}));
  await mountJobs(page,'#jobs-file',false);
  const files = page.getByTestId('tradeflowkit-job-attachments');
  await expect(files.getByRole('status')).toContainText('The requested file is not attached to this job or is no longer available.');
  await expect(files.getByRole('alert')).toHaveCount(0);
  await expect(files.getByRole('button',{name:'Download'})).toHaveCount(0);
});

test('mobile task can clear a date without losing its draft on an unrelated save response', async ({page}) => {
  await mountJobs(page,'#jobs-clear-due');
  const task = page.getByTestId('tradeflowkit-task-task-calendar');
  await expect(task).toContainText('Confirm site access');
  await task.getByRole('button',{name:'Edit',exact:true}).click();
  const editor = page.getByTestId('tradeflowkit-task-editor-task-calendar');
  const due = editor.getByLabel('Due date');
  await expect(due).toHaveValue('2026-12-06');
  await editor.getByRole('button',{name:'Clear due date',exact:true}).click();
  await expect(due).toHaveValue('');
  await editor.getByRole('button',{name:'Save task',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('The task update could not be confirmed');
  await expect(editor.getByLabel('Task title')).toHaveValue('Confirm site access');
  await expect(page.getByRole('button',{name:'Retry loading jobs'})).toHaveCount(0);
  await expect(due).toHaveValue('');
  await editor.getByRole('button',{name:'Save task',exact:true}).click();
  await expect(editor).toHaveCount(0);
  await expect(task).not.toContainText('due');
  const writes = await page.evaluate(() => (window as Window & { fixtureTaskRequests?: unknown[] }).fixtureTaskRequests);
  expect(writes).toHaveLength(2);
  expect(writes?.[0]).toEqual(writes?.[1]);
  expect(writes?.[1]).toMatchObject({id:'task-calendar',input:{expectedVersion:4,dueAt:null}});
});


test('phone job search distinguishes no matches from a failed load and clears filters without losing the job task draft', async ({page}) => {
  await mountJobs(page,'#jobs-filter');
  const search=page.getByRole('searchbox',{name:'Search jobs'});
  const status=page.getByLabel('Filter job status');
  const empty=page.getByTestId('tradeflowkit-operations-empty');
  await page.getByLabel('New task title').fill('Check the existing access note');
  await search.fill('unavailable');
  await expect(page.getByRole('alert').filter({hasText:'Jobs could not be loaded.'})).toBeVisible();
  await expect(empty).toHaveCount(0);
  await expect(page.getByLabel('New task title')).toHaveCount(0);
  await page.getByRole('button',{name:'Retry loading jobs',exact:true}).click();
  await expect(page.getByRole('alert').filter({hasText:'Jobs could not be loaded.'})).toBeVisible();
  await expect(page.getByLabel('New task title')).toHaveCount(0);
  await search.fill('Nonmatching title');
  await status.selectOption('lead');
  await expect(empty.getByText('No jobs match these filters',{exact:true})).toBeVisible();
  await expect(empty.getByText(/Convert a lead/)).toHaveCount(0);
  await expect(page.getByTestId('tradeflowkit-job-late-site')).toHaveCount(0);
  const clear=empty.getByRole('button',{name:'Clear job filters'});
  await clear.focus();
  await page.keyboard.press('Enter');
  await expect(search).toHaveValue('');
  await expect(status).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(page.getByTestId('tradeflowkit-job-late-site')).toBeVisible();
  await expect(page.getByLabel('New task title')).toHaveValue('Check the existing access note');
  const result=await page.evaluate(()=>{
    const fixture=window as Window & {fixtureJobReads?:Array<{search?:string;status?:string}>;fixtureTaskRequests?:unknown[]};
    return {lastRead:fixture.fixtureJobReads?.at(-1),writes:fixture.fixtureTaskRequests??[]};
  });
  expect(result).toEqual({lastRead:{},writes:[]});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('job appointment keeps invalid or unrelated replies in the exact draft and clears both dates', async ({page})=>{
  await mountJobs(page,'#jobs-appointment');
  const job=page.getByTestId('tradeflowkit-job-late-site');
  await expect(job).toContainText('Appointment:');
  await job.getByRole('button',{name:'Edit'}).click();
  const editor=page.getByTestId('tradeflowkit-job-editor-late-site');
  const start=editor.getByLabel('Appointment start'),end=editor.getByLabel('Appointment end');
  await expect(start).toHaveValue('2026-12-06T07:00');
  await start.fill('2026-12-06T10:00');
  await editor.getByRole('button',{name:'Save job'}).click();
  await expect(editor.getByRole('alert')).toContainText('end must follow');
  expect(await page.evaluate(()=> (window as any).fixtureJobWrites?.length??0)).toBe(0);
  await end.fill('2026-12-06T11:00');
  await editor.getByRole('button',{name:'Save job'}).click();
  await expect(page.getByText('The job update could not be confirmed. Your edits are still here.')).toBeVisible();
  await expect(start).toHaveValue('2026-12-06T10:00');
  await editor.getByRole('button',{name:'Save job'}).click();
  await expect(job).toContainText('Appointment:');
  let writes=await page.evaluate(()=> (window as any).fixtureJobWrites);
  expect(writes).toHaveLength(2);
  expect(writes[0]).toEqual(writes[1]);
  expect(writes[0].input).toMatchObject({expectedVersion:4,scheduledStart:'2026-12-06T15:00:00.000Z',scheduledEnd:'2026-12-06T16:00:00.000Z'});
  expect(writes[0].input.status).toBeUndefined();
  await job.getByRole('button',{name:'Edit'}).click();
  await expect(start).toHaveValue('2026-12-06T10:00');
  await editor.getByRole('button',{name:'Clear appointment'}).click();
  await editor.getByRole('button',{name:'Save job'}).click();
  await expect(job).toContainText('No appointment scheduled');
  writes=await page.evaluate(()=> (window as any).fixtureJobWrites);
  expect(writes[2].input).toMatchObject({expectedVersion:5,scheduledStart:null,scheduledEnd:null});
});
