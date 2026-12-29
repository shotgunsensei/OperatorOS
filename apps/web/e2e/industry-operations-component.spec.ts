import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const web = resolve(import.meta.dirname, '..');
const require = createRequire(resolve(web, 'package.json'));
const { build } = require('esbuild') as typeof import('esbuild');
let js: string, css: string;

const modules = [
  ['church-ops', 'Ready for the next service', 'Service Planning & Volunteer Coverage'],
  ['consignment', 'From rack to settlement', 'Stock queue'],
  ['permit-warranty', 'Get the job to sign-off', 'Project Control Desk'],
  ['food-truck-ops', 'Make the next stop run smoothly', 'Stop schedule'],
  ['hoa-property-management', 'Keep each property moving', 'Maintenance due queue'],
  ['pet-service-manager', 'Know who’s coming next', 'Visit agenda'],
] as const;

test.beforeAll(async () => {
  const fixture = await build({
    stdin: { resolveDir: web, loader: 'tsx', contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import Experience from './src/components/industry/IndustryExperience';
      import { ModuleAccessProvider } from './src/components/ModuleAccessContext';
      import {brandCssVariables} from './src/lib/brand';
      import './src/app/globals.css';
      const style=document.createElement('style');style.textContent=':root{'+brandCssVariables+'}';document.head.append(style);
      localStorage.setItem('activeTenantId', 'fictional-industry-tenant');
      const slug = location.pathname.split('/').at(-1);
      createRoot(document.getElementById('root')).render(<ModuleAccessProvider accessLevel="manager">
        <Experience slug={slug} Legacy={() => <p>Earlier record fixture</p>} />
      </ModuleAccessProvider>);
    `},
    bundle: true, write: false, outfile: 'industry-fixture.js', format: 'iife', platform: 'browser', jsx: 'automatic',
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"test"', 'process.env': '{}' },
    nodePaths: [resolve(web, 'node_modules'), resolve(web, '../../node_modules')],
    alias: { '@': resolve(web, 'src'), react: dirname(require.resolve('react')), 'react-dom': dirname(require.resolve('react-dom')) },
    plugins: [{ name: 'tenant-fixture', setup(plugin) {
      plugin.onResolve({ filter: /^@\/components\/TenantProvider$/ }, () => ({ path: 'tenant', namespace: 'fixture' }));
      plugin.onLoad({ filter: /^tenant$/, namespace: 'fixture' }, () => ({
        loader: 'js', contents: 'export const useTenant = () => ({activeTenant:{id:"fictional-industry-tenant",name:"Fictional operations"}})',
      }));
    } }],
  });
  js = fixture.outputFiles.find(file => file.path.endsWith('.js'))!.text;
  css = fixture.outputFiles.find(file => file.path.endsWith('.css'))!.text;
});

for (const [slug, heading, workArea] of modules) test(slug + ' renders a branded work area at desktop and mobile widths', async ({ page }, info) => {
  const failures: string[] = [];
  page.on('pageerror', err => failures.push(err.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'industry.invalid') return route.abort();
    if (/^\/(?:app-logos|app-art|app-brand)\/[a-z-]+\.svg$/.test(url.pathname)) {
      return route.fulfill({ body: readFileSync(resolve(web, 'public' + url.pathname)), contentType: 'image/svg+xml' });
    }
    if (/^\/app-brand\/[a-z-]+-hero\.webp$/.test(url.pathname)) {
      return route.fulfill({ body: readFileSync(resolve(web, 'public' + url.pathname)), contentType: 'image/webp' });
    }
    if (url.pathname === '/app/apps/' + slug) return route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>',
    });
    if (slug === 'hoa-property-management' && url.pathname === '/api/modules/hoa-property-management/private-cases/access'
      && route.request().method() === 'GET') {
      expect(route.request().headers()['x-tenant-id']).toBe('fictional-industry-tenant');
      return route.fulfill({ json: { portalOnly: false, canReview: true, canRoute: true, followups: true } });
    }
    if (url.pathname === '/api/modules/' + slug + '/industry-operations' && route.request().method() === 'GET') {
      expect(route.request().headers()['x-tenant-id']).toBe('fictional-industry-tenant');
      return route.fulfill({ json: { records: [], nextCursor: null, ...(slug==='consignment'?{capabilities:{manager:true,consignmentOwnedIntake:true}}:{}) } });
    }
    return route.abort();
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('http://industry.invalid/app/apps/' + slug);
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: js });
  await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: workArea, exact: true })).toBeVisible();
  const main = page.locator('main[data-industry]');
  await expect(main).toHaveAttribute('data-industry', slug);
  await expect.poll(() => main.locator('img').first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  const artwork = main.locator('header img[src="/app-brand/' + slug + '-hero.webp"]');
  await expect.poll(() => artwork.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  const hero = main.locator(':scope > header');
  await expect.poll(() => hero.evaluate(node => node.getBoundingClientRect().height)).toBeLessThan(205);
  await page.screenshot({ path: info.outputPath(slug + '-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await expect.poll(() => hero.evaluate(node => node.getBoundingClientRect().height)).toBeLessThan(220);
  await page.screenshot({ path: info.outputPath(slug + '-mobile.png'), fullPage: true });
  if(slug==='consignment'){
    const queue=page.getByRole('region',{name:'Stock queue',exact:true});
    await expect(queue.getByRole('heading',{name:'Stock queue',exact:true})).toBeVisible();
    await expect(queue.getByText('Consigned inventory only.',{exact:false})).toBeVisible();
    await queue.getByRole('button',{name:'Shop-owned intake and inventory (0)',exact:true}).click();
    await expect(page.getByRole('region',{name:'Shop-owned inventory intake'}).getByRole('heading',{name:'Shop-owned inventory',exact:true})).toBeVisible();
    await expect(queue).toHaveCount(0);
    await page.getByRole('button',{name:'Inventory',exact:true}).click();
    await expect(queue.getByRole('heading',{name:'Stock queue',exact:true})).toBeVisible();
  }

  await page.getByText('Earlier v2 records', { exact: true }).click();
  await expect(page.getByText('Earlier record fixture')).toBeVisible();
  expect(failures).toEqual([]);
});
test('church desk opens the next service and filters plans missing confirmed coverage', async ({page}) => {
  const slug='church-ops', tenantId='fictional-industry-tenant';
  await page.clock.setFixedTime(new Date('2026-12-06T15:00:00Z'));
  await page.setViewportSize({width:390,height:844});
  const base={tenantId,version:1,updatedAt:'2026-12-06T15:00:00Z'};
  const service = (id:string,title:string,date:string) => ({...base,id,title,kind:'service',status:'planned',data:{date,time:'09:00',location:'Fictional sanctuary',handoff:''}});
  const writes:unknown[]=[];
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.hostname!=='industry.invalid')return route.abort();
    if(url.pathname==='/app/apps/'+slug)return route.fulfill({contentType:'text/html',body:'<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>'});
    if(url.pathname==='/api/modules/'+slug+'/industry-operations'&&route.request().method()==='POST'){
      const input=route.request().postDataJSON();writes.push(input);
      return route.fulfill({json:{...base,id:'new-service',...input}});
    }
    if(url.pathname==='/api/modules/'+slug+'/industry-operations')return route.fulfill({json:{nextCursor:null,records:[
      service('old','Unclosed older service','2026-11-29'),
      service('next','This Sunday','2026-12-06'),
      service('later','Coming week','2026-12-13'),
      {...base,id:'volunteer-next',title:'Example',kind:'volunteer',status:'active',data:{name:'Example'}},
      {...base,id:'slot',title:'Greeter',kind:'coverage',status:'confirmed',data:{serviceId:'next',volunteerId:'volunteer-next',assignment:'Example',handoff:''}},
    ]}});
    return route.abort();
  });
  await page.goto('http://industry.invalid/app/apps/'+slug);
  await page.addStyleTag({content:css});await page.addScriptTag({content:js});
  await expect(page.getByRole('heading',{name:'This Sunday: Coverage & handoff'})).toBeVisible();
  await page.getByRole('button',{name:'Use as starting point'}).click();
  const planning=page.locator('#church-service-plan-form');
  await expect(planning.getByLabel('Service name')).toHaveValue('This Sunday');
  await expect(planning.getByLabel('Local start')).toHaveValue('09:00');
  await expect(planning.getByLabel('Location')).toHaveValue('Fictional sanctuary');
  await expect(planning.getByLabel('Local date')).toHaveValue('');
  await expect(planning.getByLabel('Staffing duration in minutes (optional)')).toHaveValue('');
  await expect(planning.getByLabel('Team handoff')).toHaveValue('');
  expect(writes).toHaveLength(0);
  await page.getByRole('button',{name:'Hide service form'}).click();
  await page.getByLabel('Show services').selectOption('attention');
  const schedule=page.getByRole('region',{name:'Service schedule'});
  await expect(schedule.getByRole('button',{name:/This Sunday/})).toHaveCount(0);
  await expect(schedule.getByRole('button',{name:/Coming week/})).toHaveAttribute('aria-pressed','true');
  await expect(schedule.getByRole('button',{name:/Unclosed older service/})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Coming week: Coverage & handoff'})).toBeVisible();
  await page.getByRole('button',{name:'Use as starting point'}).click();
  await planning.getByLabel('Local date').fill('2026-12-20');
  await planning.getByRole('button',{name:'Save service plan'}).click();
  await expect(schedule.getByRole('button',{name:/2026-12-20.*Coming week/})).toHaveAttribute('aria-pressed','true');
  expect(writes).toEqual([{kind:'service',status:'planned',title:'Coming week',data:{date:'2026-12-20',time:'09:00',durationMinutes:'',location:'Fictional sanctuary',handoff:''}}]);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('food truck crew sees today first and can find stops with blocked prep', async ({page}) => {
  const slug = 'food-truck-ops', tenantId = 'fictional-industry-tenant';
  await page.clock.setFixedTime(new Date('2026-12-06T15:00:00Z'));
  await page.setViewportSize({width:390,height:844});
  const base = {tenantId,version:1,updatedAt:'2026-12-06T15:00:00Z'};
  const event = (id:string,title:string,date:string,status:string) => ({
    ...base,id,title,status,kind:'service_event',data:{date,startTime:'11:00',location:'Fictional venue',lead:'Example'},
  });
  let crewTask={...base,id:'prep-today',title:'Pack today foil trays',kind:'prep_item',status:'pending',data:{eventId:'late-prep',quantity:12,unit:'trays',assignedTo:'Example',handoff:'Clean station'}};
  const prepWrites:unknown[]=[];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'industry.invalid') return route.abort();
    if (url.pathname === '/app/apps/'+slug) return route.fulfill({contentType:'text/html',body:'<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>'});
    if(url.pathname==='/api/modules/'+slug+'/industry-operations/prep-today'&&route.request().method()==='PATCH'){
      const body=route.request().postDataJSON();prepWrites.push(body);expect(body.expectedVersion).toBe(crewTask.version);
      crewTask={...crewTask,status:body.status,data:body.data,version:crewTask.version+1};return route.fulfill({json:crewTask});
    }
    if (url.pathname === '/api/modules/'+slug+'/industry-operations') return route.fulfill({json:{nextCursor:null,capabilities:{manager:true},records:[
      event('old','Yesterday unclosed','2026-12-05','serving'),
      event('today','Serving at the park','2026-12-06','serving'),
      event('late-prep','Today later venue','2026-12-06','prepping'),crewTask,
      event('next','Tomorrow at market','2026-12-07','prepping'),
      event('closed','Closed fair','2026-12-04','closed'),
      event('partial','Partial receipts','2026-12-03','closed'),
      event('done','Zero sales confirmed','2026-12-02','closed'),
      {...base,id:'partial-actuals',title:'Actuals',kind:'event_actuals',status:'recorded',data:{eventId:'partial',salesCents:8800,foodCents:null,laborCents:0,feesCents:0}},
      {...base,id:'done-actuals',title:'Actuals',kind:'event_actuals',status:'recorded',data:{eventId:'done',salesCents:0,foodCents:0,laborCents:0,feesCents:0}},
      {...base,id:'prep',title:'Pack drink cups',kind:'prep_item',status:'blocked',data:{eventId:'next',quantity:30,unit:'cups',assignedTo:'Example',handoff:'Waiting for delivery'}},
    ]}});
    return route.abort();
  });
  await page.goto('http://industry.invalid/app/apps/'+slug);
  await page.addStyleTag({content:css}); await page.addScriptTag({content:js});
  const schedule = page.getByRole('region',{name:'Stop schedule'});
  await expect(schedule.getByRole('button',{name:/Serving at the park/})).toHaveAttribute('aria-pressed','true');
  await expect(schedule.getByRole('button',{name:/Tomorrow at market/})).toContainText('1 blocked prep');
  await page.getByText("Today's crew prep work",{exact:true}).click();
  const crew=page.getByRole('region',{name:"Today's crew prep work"});
  await expect(crew).toContainText('Pack today foil trays');await expect(crew).not.toContainText('Pack drink cups');
  await crew.getByRole('button',{name:'Review Pack today foil trays for Today later venue'}).click();
  const outcome=crew.getByRole('region',{name:'Exact crew prep task outcome'});
  await expect(outcome.getByRole('button',{name:'Record exact prep task outcome'})).toBeDisabled();
  await outcome.getByRole('checkbox').check();await outcome.getByRole('button',{name:'Record exact prep task outcome'}).click();
  await expect(crew).toContainText('Pack today foil trays — original task updated: physically ready.');
  expect(prepWrites).toEqual([{status:'ready',data:{eventId:'late-prep',quantity:12,unit:'trays',assignedTo:'Example',handoff:'Clean station'},expectedVersion:1}]);

  await page.getByLabel('Show stops').selectOption('blocked');
  await expect(schedule.getByRole('button')).toHaveCount(1);
  await expect(page.getByRole('heading',{name:'Tomorrow at market'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Update Pack drink cups',exact:true})).toBeVisible();
  await page.getByLabel('Show stops').selectOption('history');
  await expect(schedule.getByRole('button',{name:/Closed fair/})).toBeVisible();
  await page.getByLabel('Show stops').selectOption('missingActuals');
  await expect(schedule.getByRole('button')).toHaveCount(2);
  await expect(schedule.getByRole('button',{name:/Closed fair/})).toContainText('Manager actuals missing');
  await expect(schedule.getByRole('button',{name:/Partial receipts/})).toContainText('Manager actuals incomplete');
  await expect(schedule.getByRole('button',{name:/Zero sales confirmed/})).toHaveCount(0);
  await schedule.getByRole('button',{name:/Partial receipts/}).click();
  const contribution=page.getByRole('region',{name:'Manager stop contribution'});
  await expect(contribution.getByText('Not calculated')).toBeVisible();
  await expect(contribution.getByRole('button',{name:'Update recorded actuals'})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('consignment manager downloads one consignor’s outstanding and recorded sales', async ({page}) => {
  const slug='consignment', tenantId='fictional-industry-tenant';
  await page.setViewportSize({width:390,height:844});
  const base={tenantId,version:1,updatedAt:'2026-12-06T15:00:00Z'};
  const owner=(id:string,title:string)=>({...base,id,title,kind:'consignor',status:'active',data:{reference:id}});
  const sale=(id:string,title:string,consignorId:string,status:string)=>({...base,id,title,status,kind:'stock_item',
    data:{consignorId,sku:id,consignorShareBps:6000,saleCents:1550,saleDate:'2026-12-05',settledDate:'2026-12-06',settlementReference:'Receipt 14'}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.hostname!=='industry.invalid')return route.abort();
    if(url.pathname==='/app/apps/'+slug)return route.fulfill({contentType:'text/html',body:'<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>'});
    if(url.pathname==='/api/modules/'+slug+'/industry-operations')return route.fulfill({json:{nextCursor:null,capabilities:{manager:true},records:[
      owner('apple','Apple Workshop'),owner('beech','Beech Workshop'),
      sale('apple-new','Stoneware mug','apple','sold'),sale('apple-done','Tea tray','apple','settled'),
      sale('beech-new','Birch stool','beech','sold'),
    ]}});
    return route.abort();
  });
  await page.goto('http://industry.invalid/app/apps/'+slug);
  await page.addStyleTag({content:css});await page.addScriptTag({content:js});
  await page.getByRole('button',{name:'Consignors',exact:true}).click();
  await page.getByRole('button',{name:'Open settlements for Apple Workshop'}).click();
  await expect(page.getByText('$9.30 owed across 1 visible sales')).toBeVisible();
  await expect(page.getByText('Birch stool')).toHaveCount(0);
  const [file]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Download current settlement summary',exact:true}).click()]);
  const body=readFileSync((await file.path())!,'utf8');
  expect(body).toContain('OUTSTANDING: $9.30');
  expect(body).toContain('Stoneware mug');
  expect(body).toContain('Tea tray');
  expect(body).toContain('Receipt 14');
  expect(body).not.toMatch(/Beech Workshop|Birch stool/);
  await page.getByLabel('Show settlements for').selectOption('');
  await expect(page.getByText('Birch stool')).toBeVisible();
  await expect(page.getByRole('button',{name:'Download current settlement summary',exact:true})).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('construction commitment queue opens the exact due record across jobs', async ({page}) => {
  const slug='permit-warranty', tenantId='fictional-industry-tenant';
  await page.clock.setFixedTime(new Date('2026-12-06T15:00:00Z'));
  await page.setViewportSize({width:390,height:844});
  const base={tenantId,version:1,updatedAt:'2026-12-06T15:00:00Z'};
  const job=(id:string,title:string)=>({...base,id,title,kind:'project',status:'active',data:{owner:'Example',site:'Fictional site',targetDate:'2026-12-11'}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.hostname!=='industry.invalid')return route.abort();
    if(url.pathname==='/app/apps/'+slug)return route.fulfill({contentType:'text/html',body:'<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>'});
    if(url.pathname==='/api/modules/'+slug+'/industry-operations')return route.fulfill({json:{nextCursor:null,records:[
      job('library','Library renovation'),job('market','Market hall'),
      {...base,id:'city',title:'City electrical permit',kind:'permit',status:'submitted',data:{projectId:'library',nextDate:'2026-12-10'}},
      {...base,id:'door',title:'Door closer callback',kind:'warranty',status:'reported',data:{projectId:'market',reported:'2026-12-01',due:'2026-12-05',contact:'Example'}},
      {...base,id:'resolved',title:'Resolved hinge callback',kind:'warranty',status:'resolved',data:{projectId:'market',due:'2026-12-04'}},
    ]}});
    return route.abort();
  });
  await page.goto('http://industry.invalid/app/apps/'+slug);
  await page.addStyleTag({content:css});await page.addScriptTag({content:js});
  const queue=page.getByRole('region',{name:'Open commitments'});
  await expect(queue.getByRole('button').first()).toHaveText('Door closer callback');
  await page.getByLabel('Show commitments').selectOption('due');
  await expect(queue.getByRole('button')).toHaveCount(1);
  await expect(queue.getByText(/Overdue 2026-12-05/)).toBeVisible();
  await queue.getByRole('button',{name:'Door closer callback'}).click();
  await expect(page.getByRole('combobox',{name:/^Current project/})).toHaveValue('market');
  await expect(page.getByRole('button',{name:'Warranty callbacks'})).toHaveAttribute('aria-pressed','true');
  await expect(page.getByRole('heading',{name:'Door closer callback'})).toBeFocused();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('property visit agenda separates scheduled work from deadlines and review', async ({page}) => {
  const slug='hoa-property-management',tenantId='fictional-industry-tenant';
  await page.clock.setFixedTime(new Date('2026-12-06T15:00:00Z'));
  await page.setViewportSize({width:390,height:844});
  const base={tenantId,version:1,updatedAt:'2026-12-06T15:00:00Z'};
  const order=(id:string,title:string,status:string,scheduledDate:string|null,dueDate:string)=>({
    ...base,id,title,status,kind:'maintenance',data:{unitId:'unit',scheduledDate,dueDate,assignee:'Example Maintenance',
      category:'plumbing',priority:'standard',description:'Fictional repair',resolution:status==='awaiting_acceptance'?'Replaced valve':null},
  });
  let visit=order('today','Valve visit','scheduled','2026-12-06','2026-12-08');
  const received:unknown[]=[];
  let review=order('review','Pump repair','awaiting_acceptance','2026-12-05','2026-12-08');
  let reviewWrites=0;
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.hostname!=='industry.invalid')return route.abort();
    if(url.pathname==='/app/apps/'+slug)return route.fulfill({contentType:'text/html',body:'<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>'});
    if(url.pathname==='/api/modules/'+slug+'/private-cases/access')
      return route.fulfill({json:{portalOnly:false,canReview:true,canRoute:true,followups:true}});
    if(url.pathname==='/api/modules/'+slug+'/industry-operations/today'&&route.request().method()==='PATCH'){
      const body=route.request().postDataJSON();
      received.push(body);
      visit={...visit,version:2,data:{...visit.data,...body.data}};
      return route.fulfill({json:visit});
    }
    if(url.pathname==='/api/modules/'+slug+'/industry-operations/review'&&route.request().method()==='PATCH'){
      const body=route.request().postDataJSON();
      expect(body).toEqual({expectedVersion:1,status:'accepted',data:{reviewNote:'Pressure checked'}});
      reviewWrites++;
      review={...review,version:2,status:'accepted',data:{...review.data,...body.data}};
      return route.fulfill({json:{...review,data:{...review.data,reviewNote:'Wrong receipt'}}});
    }
    if(url.pathname==='/api/modules/'+slug+'/industry-operations')return route.fulfill({json:{nextCursor:null,capabilities:{manager:true},records:[
      {...base,id:'unit',title:'Fictional property',kind:'unit',status:'active',data:{propertyName:'Example Court',unitCode:'A-12'}},
      order('past','Earlier visit','scheduled','2026-12-05','2026-12-10'),
      visit,
      order('next','Upcoming inspection','scheduled','2026-12-07','2026-12-05'),
      review,
      order('not-ready','Awaiting a schedule','assigned',null,'2026-12-04'),
      order('closed','Closed repair','accepted','2026-12-05','2026-12-06'),
    ]}});
    return route.abort();
  });
  await page.goto('http://industry.invalid/app/apps/'+slug);
  await page.addStyleTag({content:css});await page.addScriptTag({content:js});
  await page.getByRole('button',{name:'Visit agenda'}).click();
  const agenda=page.getByRole('region',{name:'Maintenance visit agenda'});
  await expect(agenda.getByRole('region',{name:'Past scheduled date'})).toContainText('Earlier visit');
  await expect(agenda.getByRole('region',{name:'Scheduled today'})).toContainText('Valve visit');
  await expect(agenda.getByRole('region',{name:'Upcoming visits'})).toContainText('Upcoming inspection');
  await expect(agenda.getByRole('region',{name:'Ready for acceptance'})).toContainText('Pump repair');
  await expect(agenda).not.toContainText('Awaiting a schedule');
  await expect(agenda).not.toContainText('Closed repair');
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await agenda.getByRole('button',{name:'Review work: Pump repair'}).click();
  const details=page.getByRole('region',{name:'Work order details'});
  await expect(details).toBeFocused();
  await expect(details.getByRole('heading',{name:'Pump repair'})).toBeVisible();
  await expect(details.getByRole('button',{name:'Accept completed work'})).toBeVisible();
  await page.getByRole('button',{name:'Visit agenda'}).click();
  await agenda.getByRole('button',{name:'Open visit: Valve visit'}).click();
  await details.getByText('Change visit date',{exact:true}).click();
  await details.getByLabel('New visit date').fill('2026-12-09');
  await details.getByRole('button',{name:'Save new visit date'}).click();
  await expect(details.getByText('Scheduled: 2026-12-09',{exact:true})).toBeVisible();
  expect(received).toEqual([{status:'scheduled',data:{scheduledDate:'2026-12-09'},expectedVersion:1}]);
  await page.reload();
  await page.addStyleTag({content:css});await page.addScriptTag({content:js});
  await page.getByRole('button',{name:'Visit agenda'}).click();
  const upcoming=agenda.getByRole('region',{name:'Upcoming visits'});
  await expect(upcoming.getByText('Scheduled: 2026-12-09 · Due: 2026-12-08')).toBeVisible();
  await expect(agenda.getByRole('region',{name:'Scheduled today'})).not.toContainText('Valve visit');
  await agenda.getByRole('button',{name:'Review work: Pump repair'}).click();
  await details.getByLabel('Review outcome or rework needed').fill('Pressure checked');
  await details.getByRole('button',{name:'Accept completed work'}).click();
  await expect(page.getByRole('alert').filter({hasText:'The exact saved record could not be verified'})).toBeVisible();
  await expect(details.getByLabel('Review outcome or rework needed')).toHaveValue('Pressure checked');
  await expect(details.getByRole('button',{name:'Accept completed work'})).toBeDisabled();
  expect(reviewWrites).toBe(1);
  await page.getByRole('button',{name:'Refresh records',exact:true}).click();
  await page.getByRole('button',{name:'Accepted history',exact:true}).click();
  const history=page.getByRole('region',{name:'Accepted maintenance history'});
  await expect(history.getByText('Acceptance note: Pressure checked',{exact:true})).toBeVisible();
  await expect(history.getByText('Acceptance note: Wrong receipt',{exact:true})).toHaveCount(0);
  expect(reviewWrites).toBe(1);
});
test('390px Permit desk finds an exact project by site without changing the current job',async({page})=>{
  const slug='permit-warranty',tenantId='fictional-industry-tenant';
  const job=(id:string,title:string,site:string)=>({id,title,kind:'project',status:'active',tenantId,version:1,
    updatedAt:'2026-12-06T15:00:00Z',data:{site,owner:'Synthetic lead',targetDate:'2027-02-10'}});
  const projects=[job('front','Front Lobby','Cedar North'),job('loading','Loading Dock','Cedar South'),job('warranty','Front Lobby','Birch Annex')];
  const writes:string[]=[];
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.hostname!=='industry.invalid')return route.abort();
    if(url.pathname==='/app/apps/'+slug)return route.fulfill({contentType:'text/html',
      body:'<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div></body></html>'});
    if(url.pathname==='/api/modules/'+slug+'/industry-operations'){
      if(route.request().method()!=='GET')writes.push(route.request().method());
      return route.fulfill({json:{nextCursor:null,records:projects,capabilities:{manager:true}}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto('http://industry.invalid/app/apps/'+slug);
  await page.addStyleTag({content:css});await page.addScriptTag({content:js});
  const picker=page.getByRole('combobox',{name:'Current project',exact:true});
  const search=page.getByRole('searchbox',{name:'Find loaded projects'});
  const overview=page.getByRole('region',{name:'Project overview'});
  await expect(picker).toHaveValue('front');
  await search.fill('bIRCH lobby',{timeout:3500});
  await expect(picker.getByRole('option',{name:'Loading Dock · Cedar South'})).toHaveCount(0);
  await expect(picker).toHaveValue('front');
  await expect(overview).toContainText('Cedar North');
  await picker.selectOption('warranty');
  await expect(overview).toContainText('Birch Annex');
  await search.fill('No such job');
  await expect(page.getByText('No loaded projects match. Your current project stays open.')).toBeVisible();
  await expect(picker).toHaveValue('warranty');
  await page.getByRole('button',{name:'Clear project search',exact:true}).click();
  await expect(search).toBeFocused();
  await expect(picker.getByRole('option')).toHaveCount(3);
  await expect(picker).toHaveValue('warranty');
  expect(writes).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px Church coordinator filters same-name services by their saved location and coverage',async({page})=>{
  const slug='church-ops',tenantId='fictional-industry-tenant';
  const base={tenantId,version:1,updatedAt:'2026-12-06T15:00:00Z'};
  const service=(id:string,location:string,handoff:string)=>({...base,id,title:'Sunday service',kind:'service',status:'planned',
    data:{date:'2026-12-06',time:'09:00',location,handoff}});
  const writes:string[]=[];
  const records=[
    service('north','North Hall','North crew opens the north entrance.'),
    service('south','South Hall','South crew opens the south entrance.'),
    {...base,id:'south-volunteer',title:'South volunteer',kind:'volunteer',status:'active',data:{team:'Fictional role'}},
    {...base,id:'south-role',title:'South greeter',kind:'coverage',status:'confirmed',data:{serviceId:'south',volunteerId:'south-volunteer',assignment:'Fictional role',handoff:''}},
  ];
  await page.clock.setFixedTime(new Date('2026-12-06T15:00:00Z'));
  await page.setViewportSize({width:390,height:844});
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.hostname!=='industry.invalid')return route.abort();
    if(url.pathname==='/app/apps/'+slug)return route.fulfill({contentType:'text/html',
      body:'<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div></body></html>'});
    if(url.pathname==='/api/modules/'+slug+'/industry-operations'){
      if(route.request().method()!=='GET')writes.push(route.request().method());
      return route.fulfill({json:{records,nextCursor:null,capabilities:{manager:true}}});
    }
    return route.abort();
  });
  await page.goto('http://industry.invalid/app/apps/'+slug);
  await page.addStyleTag({content:css});await page.addScriptTag({content:js});
  const schedule=page.getByRole('region',{name:'Service schedule'});
  const details=page.getByRole('region',{name:'Coverage and handoff'});
  const location=page.getByRole('combobox',{name:'Service location',exact:true});
  await location.selectOption({label:'South Hall'},{timeout:3500});
  await expect(schedule.getByRole('button',{name:/Sunday service/})).toHaveCount(1);
  await expect(details).toContainText('South crew opens the south entrance.');
  await expect(details).not.toContainText('North crew');
  await page.getByLabel('Show services').selectOption('attention');
  await expect(schedule.getByText('No service plans in this view.')).toBeVisible();
  await expect(details).toHaveCount(0);
  await location.selectOption({label:'North Hall'});
  await expect(details).toContainText('North crew opens the north entrance.');
  await expect(details).not.toContainText('South crew');
  expect(writes).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px Church manager triages due blockers and opens the exact service without editing plans',async({page})=>{
  const slug='church-ops',tenantId='fictional-industry-tenant';
  const base={tenantId,version:1,updatedAt:'2026-12-06T15:00:00Z'};
  const service=(id:string,location:string,status='planned')=>({...base,id,title:'Sunday service',kind:'service',status,
    data:{date:'2026-12-13',time:'09:00',location,handoff:''}});
  const blocker=(id:string,title:string,serviceId:string,due:string,status='open')=>({...base,id,title,kind:'service_blocker',
    status,data:{serviceId,due,owner:'Setup crew',detail:'Confidential fixture detail',decision:''}});
  const records=[
    service('north','North Hall'),service('south','South Hall'),service('closed','Completed hall','completed'),
    blocker('door','Door access overdue','north','2026-12-05'),
    blocker('sound','Sound check today','south','2026-12-06'),
    blocker('lights','Lighting due this week','south','2026-12-13'),
    blocker('riser','Staging due later','north','2026-12-14'),
    blocker('missing','Orphaned blocker','unknown','2026-12-05'),
    blocker('invalid','Invalid date source','north','2026-02-30'),
    blocker('resolved','Resolved requirement','south','2026-12-05','resolved'),
    blocker('held','Completed service blocker','closed','2026-12-05'),
  ];
  const requests:string[]=[];
  let manager=true;
  await page.clock.setFixedTime(new Date('2026-12-06T15:00:00Z'));
  await page.setViewportSize({width:390,height:844});
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.hostname!=='industry.invalid')return route.abort();
    if(url.pathname==='/app/apps/'+slug)return route.fulfill({contentType:'text/html',
      body:'<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>'});
    if(url.pathname==='/api/modules/'+slug+'/industry-operations'){
      requests.push(req.method());
      return route.fulfill({json:{records,nextCursor:null,capabilities:{manager}}});
    }
    return route.abort();
  });
  await page.goto('http://industry.invalid/app/apps/'+slug);
  await page.addStyleTag({content:css});await page.addScriptTag({content:js});
  await page.getByRole('combobox',{name:'Service location',exact:true}).selectOption({label:'North Hall'});
  await page.getByText('Readiness blocker queue',{exact:true}).click();
  const queue=page.getByRole('region',{name:'Readiness blocker queue'});
  await queue.getByLabel('Readiness review date',{exact:true}).fill('2026-12-06');
  await expect(queue.getByRole('button',{name:/Door access overdue/})).toBeVisible();
  await expect(queue.getByRole('button',{name:/Sound check today/})).toBeVisible();
  await expect(queue.getByRole('button',{name:/Lighting due this week/})).toHaveCount(0);
  for(const text of ['Confidential fixture detail','Orphaned blocker','Invalid date source','Resolved requirement','Completed service blocker'])
    await expect(queue.getByText(text,{exact:false})).toHaveCount(0);
  const range=queue.getByRole('combobox',{name:'Blockers due',exact:true});
  await range.selectOption('week');
  await expect(queue.getByRole('button',{name:/Lighting due this week/})).toBeVisible();
  await expect(queue.getByRole('button',{name:/Staging due later/})).toHaveCount(0);
  await range.selectOption('current');
  await queue.getByRole('button',{name:/Sound check today.*South Hall/}).click();
  const desk=page.getByRole('region',{name:'Coverage and handoff'});
  const blockerCard=desk.getByRole('article',{name:'Sound check today',exact:true});
  await expect(blockerCard.getByRole('heading',{name:'Sound check today',exact:true})).toBeFocused();
  await expect(desk).toContainText('South Hall');
  await expect(desk.getByRole('article',{name:'Door access overdue'})).toHaveCount(0);
  await expect(blockerCard.getByRole('textbox',{name:'Decision note'})).toBeEmpty();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  expect(requests).toEqual(['GET']);
  manager=false;
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(page.getByText('Readiness blocker queue',{exact:true})).toHaveCount(0);
  await expect.poll(()=>requests).toEqual(['GET','GET']);
});

test('390px Property manager downloads only an exact redacted visit handoff and refuses stale or revoked evidence',async({page})=>{
  const tenantId='fictional-industry-tenant',slug='hoa-property-management',date='2026-12-06';
  await page.clock.setFixedTime(new Date(date+'T15:00:00Z'));
  await page.setViewportSize({width:390,height:844});
  const base={tenantId,version:1,updatedAt:date+'T15:00:00Z'};
  const unit={...base,id:'hidden-unit-id',kind:'unit',title:'Hidden unit title',status:'active',data:{propertyName:'Example Court',unitCode:'A-12'}};
  const visit={...base,id:'hidden-work-id',kind:'maintenance',title:'Private order title',status:'scheduled',
    data:{unitId:unit.id,scheduledDate:date,dueDate:'2026-12-08',category:'plumbing',priority:'urgent',assignee:'Private worker',description:'Private access instructions'}};
  let manager=true,revision=1,reads=0;
  const writes:string[]=[];
  const downloads:string[]=[];
  page.on('download',d=>downloads.push(d.suggestedFilename()));
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.hostname!=='industry.invalid')return route.abort();
    if(url.pathname==='/app/apps/'+slug)return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname==='/api/modules/'+slug+'/private-cases/access')
      return route.fulfill({json:{portalOnly:false,canReview:true,canRoute:true,followups:true}});
    if(url.pathname==='/api/modules/'+slug+'/industry-operations'){
      if(req.method()!=='GET')writes.push(req.method());
      expect(req.headers()['x-tenant-id']).toBe(tenantId);
      reads++;
      return route.fulfill({json:{nextCursor:null,capabilities:{manager},records:[
        unit,{...visit,version:revision},{...visit,id:'another-date',data:{...visit.data,scheduledDate:'2026-12-07'}},
        {...visit,id:'ordinary',data:{...visit.data,dueDate:'2026-12-05',category:'grounds',priority:'standard'}},
        {...visit,id:'awaiting',status:'awaiting_acceptance'},
      ]}});
    }
    return route.abort();
  });
  await page.goto('http://industry.invalid/app/apps/'+slug);
  await page.addStyleTag({content:css});await page.addScriptTag({content:js});
  await page.getByRole('button',{name:'Visit agenda'}).click();
  const handoff=page.getByRole('region',{name:'Daily maintenance handoff'});
  await expect(handoff.getByRole('heading',{name:'Daily maintenance handoff'})).toBeVisible({timeout:5000});
  await handoff.getByRole('button',{name:'Review scheduled day'}).click();
  await expect(handoff).toContainText('Example Court / A-12');
  await expect(handoff).toContainText('2 scheduled visits');
  await expect(handoff).toContainText('Urgent: 1 · Standard: 1 · Planned: 0');
  await expect(handoff.getByRole('listitem')).toHaveText([
    'Example Court / A-12 | Plumbing | Urgent | Due 2026-12-08',
    'Example Court / A-12 | Grounds | Standard | Due 2026-12-05',
  ]);
  expect(reads).toBe(1);
  const [download]=await Promise.all([page.waitForEvent('download'),handoff.getByRole('button',{name:'Download verified handoff'}).click()]);
  expect(download.suggestedFilename()).toBe('maintenance-handoff-'+date+'.txt');
  const parts:Buffer[]=[];
  for await(const part of await download.createReadStream())parts.push(Buffer.from(part));
  const body=Buffer.concat(parts).toString('utf8');
  expect(body).toContain('Urgent: 1 | Standard: 1 | Planned: 0');
  expect(body).toContain('Example Court / A-12 | Plumbing | Urgent | Due 2026-12-08\nExample Court / A-12 | Grounds | Standard | Due 2026-12-05');
  expect(body).not.toMatch(/hidden-|Private|2026-12-07|fictional-industry-tenant/);
  expect(reads).toBe(2);
  revision=2;
  await handoff.getByRole('button',{name:'Download verified handoff'}).click();
  await expect(handoff.getByRole('alert')).toContainText('changed or is no longer available');
  await expect(handoff.getByRole('button',{name:'Download verified handoff'})).toHaveCount(0);
  await page.getByRole('button',{name:'Refresh records'}).click();
  await handoff.getByRole('button',{name:'Review scheduled day'}).click();
  manager=false;
  await handoff.getByRole('button',{name:'Download verified handoff'}).click();
  await expect(handoff.getByRole('alert')).toContainText('changed or is no longer available');
  expect(writes).toEqual([]);
  expect(downloads).toEqual(['maintenance-handoff-'+date+'.txt']);
});

test('390px HOA issue quick picks preserve custom input, exclude inactive units and reopen urgent work',async({page})=>{
  const tenantId='fictional-industry-tenant',slug='hoa-property-management';
  await page.clock.setFixedTime(new Date('2026-12-06T15:00:00Z'));
  await page.setViewportSize({width:390,height:844});
  const base={tenantId,version:1,updatedAt:'2026-12-06T15:00:00Z'};
  const unit={...base,id:'unit',kind:'unit',title:'Example Court',status:'active',data:{propertyName:'Example Court',unitCode:'A-12'}};
  const retired={...unit,id:'retired',status:'retired',data:{...unit.data,unitCode:'Retired B'}};
  const ordinary={...base,id:'ordinary',kind:'maintenance',title:'Routine grass cut',status:'reported',data:{unitId:unit.id,category:'grounds',priority:'standard',description:'Routine',dueDate:'2026-12-06'}};
  const records:unknown[]=[unit,retired,ordinary];
  let writes=0;
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.hostname!=='industry.invalid')return route.abort();
    if(url.pathname==='/app/apps/'+slug)return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname==='/api/modules/'+slug+'/private-cases/access')return route.fulfill({json:{portalOnly:false,canReview:true,canRoute:true,followups:true}});
    if(url.pathname==='/api/modules/'+slug+'/industry-operations'){
      expect(req.headers()['x-tenant-id']).toBe(tenantId);
      if(req.method()==='GET')return route.fulfill({json:{nextCursor:null,capabilities:{manager:true},records}});
      expect(req.method()).toBe('POST');writes++;
      const sent=req.postDataJSON();
      expect(sent).toMatchObject({kind:'maintenance',title:'Check pump leak',status:'reported',data:{unitId:'unit',category:'plumbing',priority:'urgent',description:'Water below valve',dueDate:'2026-12-07',assignee:null,scheduledDate:null}});
      const saved={...base,id:'new-order',...sent};
      records.push(saved);return route.fulfill({status:201,json:saved});
    }
    return route.abort();
  });
  await page.goto('http://industry.invalid/app/apps/'+slug);
  await page.addStyleTag({content:css});await page.addScriptTag({content:js});
  const form=page.getByRole('form',{name:'Report an issue'});
  await expect(form.getByLabel('Linked unit').locator('option[value="retired"]')).toHaveCount(0);
  await form.getByLabel('Linked unit').selectOption('unit');
  await form.getByRole('button',{name:'Water leak',exact:true}).click();
  await expect(form.getByLabel('Issue title')).toHaveValue('Water leak');
  await expect(form.getByLabel('Category')).toHaveValue('plumbing');
  await form.getByLabel('Issue title').fill('Check pump leak');
  await form.getByLabel('What needs attention?').fill('Water below valve');
  await form.getByRole('button',{name:'Power or lighting'}).click();
  await expect(form.getByLabel('Issue title')).toHaveValue('Check pump leak');
  await expect(form.getByLabel('Category')).toHaveValue('plumbing');
  await expect(form.getByLabel('What needs attention?')).toHaveValue('Water below valve');
  await form.getByRole('group',{name:'Quick priority'}).getByRole('button',{name:'Urgent',exact:true}).click();
  await form.getByRole('group',{name:'Quick deadline'}).getByRole('button',{name:'Tomorrow',exact:true}).click();
  await expect(form.getByLabel('Due date')).toHaveValue('2026-12-07');
  await form.getByRole('button',{name:'Add to due queue'}).click();
  const queue=page.getByRole('region',{name:'Maintenance due queue'});
  await expect(queue).toContainText('Check pump leak');
  await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
  await queue.getByLabel('Queue view').selectOption('urgent');
  await expect(queue).toContainText('Check pump leak');
  await expect(queue).not.toContainText('Routine grass cut');
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  expect(writes).toBe(1);
});


test('390px Church service day joins exact native desks and keeps the completed service open for follow-up',async({page})=>{
  const slug='church-ops',tenantId='fictional-industry-tenant',base={tenantId,version:1,updatedAt:'2026-12-06T15:00:00Z'};
  const service=(id:string,location:string)=>({...base,id,title:'Sunday service',kind:'service',status:'planned',
    data:{date:'2026-12-06',time:'09:00',location,handoff:''}});
  const records=[service('north','North Hall'),service('south','South Hall'),
    {...base,id:'north-blocker',kind:'service_blocker',status:'open',title:'North door staffing',data:{serviceId:'north',due:'2026-12-06',owner:'Welcome',detail:'Open',decision:''}},
    {...base,id:'south-cue',kind:'service_cue',status:'waiting',title:'South welcome',data:{serviceId:'south',time:'09:15',owner:'Welcome',instruction:'Welcome'}}];
  const writes:unknown[]=[];
  await page.clock.setFixedTime(new Date('2026-12-06T15:00:00Z'));
  await page.setViewportSize({width:390,height:844});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.hostname!=='industry.invalid')return route.abort();
    if(url.pathname==='/app/apps/'+slug)return route.fulfill({contentType:'text/html',
      body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
    const basePath='/api/modules/'+slug+'/industry-operations';
    if(url.pathname===basePath)return route.fulfill({json:{records,nextCursor:null,capabilities:{manager:true}}});
    if(url.pathname===basePath+'/south'&&route.request().method()==='PATCH'){
      const body=route.request().postDataJSON();writes.push(body);
      const row=records[1];row.status='completed';row.version++;
      return route.fulfill({json:row});
    }
    return route.abort();
  });
  await page.goto('http://industry.invalid/app/apps/'+slug);
  await page.addStyleTag({content:css});await page.addScriptTag({content:js});
  const desk=page.getByRole('region',{name:'Service day desk'}),schedule=page.getByRole('region',{name:'Service schedule'});
  const workday=page.getByRole('region',{name:'Service operations workday'});
  await workday.getByLabel('Choose service for workday').selectOption('north');
  await expect(workday).toContainText('North Hall');
  await workday.getByRole('button',{name:'Review current service readiness'}).click();
  await expect(page.locator('#church-day-north-readiness')).toBeFocused();
  await workday.getByLabel('Choose service for workday').selectOption('south');
  await expect(workday).toContainText('South Hall');
  await workday.getByRole('button',{name:'Open selected service desk'}).click();
  await expect(page.locator('#church-selected-service-south')).toBeFocused();
  expect(writes).toEqual([]);
  const select=page.getByRole('combobox',{name:'Service location',exact:true});
  await select.selectOption('North Hall');
  await expect(desk.getByRole('button',{name:'Record service held',exact:true})).toBeDisabled();
  await desk.getByRole('button',{name:/1\. Readiness/}).click();
  await expect(page.locator('#church-day-north-readiness')).toBeFocused();
  await expect(page.locator('#church-day-north-readiness').getByText('North door staffing',{exact:true})).toBeVisible();
  // Moving to another service must not operate on this blocker or its old review.
  await select.selectOption('South Hall');
  await desk.getByRole('button',{name:/4\. Run of show/}).click();
  await expect(page.locator('#church-day-south-cues')).toBeFocused();
  await expect(page.getByText('Now: South welcome',{exact:true})).toBeVisible();
  await desk.getByRole('button',{name:'Record service held',exact:true}).click();
  const review=desk.getByRole('region',{name:'Review exact service outcome'});
  await expect(review).toContainText('South Hall');await expect(review).toContainText('0/1 cues done');
  await expect(review.getByRole('button',{name:'Confirm service held'})).toBeDisabled();expect(writes).toEqual([]);
  await review.getByRole('checkbox').check();
  await review.getByRole('button',{name:'Confirm service held'}).click();
  await expect(page.getByRole('region',{name:'Coverage and handoff'})).toContainText('Service held');
  await expect(schedule.getByRole('button',{name:/Sunday service/})).toHaveCount(2);
  await expect(desk.getByRole('button',{name:/5\. After-action/})).toBeEnabled();
  await desk.getByRole('button',{name:/5\. After-action/}).click();
  await expect(page.locator('#church-day-south-after-action')).toBeFocused();
  expect(writes).toEqual([{status:'completed',expectedVersion:1}]);
  expect(records[3].status).toBe('waiting');
});
