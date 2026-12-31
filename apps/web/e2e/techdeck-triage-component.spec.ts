import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';

test('mobile TechDeck triage separates active breaches and keeps counts current', async ({ page }) => {
  const web = resolve(import.meta.dirname, '..');
  const bundle = await build({
    stdin: { resolveDir: web, loader: 'tsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import Queue from './src/components/module-shells/TechDeckTicketQueue';
      createRoot(document.querySelector('main')).render(<Queue tenantKey="test-site" currentUserId="tech" canWriteTickets canManageTickets={false}/>);
    ` },
    bundle:true, write:false, outdir:resolve(web,'test-results/fixture'), jsx:'automatic',
    define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'techdeck-focus-fixture',setup(plugin) {
      plugin.onResolve({filter:/^@\/lib\/auth$|^\.\/OutcomeWorkflowAction$/},args=>({path:args.path,namespace:'fixture'}));
      plugin.onLoad({filter:/.*/,namespace:'fixture'},args=>{
        if(args.path==='./OutcomeWorkflowAction') return {contents:'export default function Outcome(){return null;}'};
        return {contents: `
          const ticket = values => ({tenantId:'test-site',priority:'medium', status:'open', assignedToUserId:'tech', version:1, createdAt:'2026-12-06T08:00:00Z', ...values});
          let fixtures = [
            ticket({id:'later', number:3, title:'Meeting room tablet', responseDeadline:'2026-12-06T11:59:00Z'}),
            ticket({id:'closed', number:4, title:'Closed printer restore', status:'resolved', priority:'critical', responseDeadline:'2026-12-06T09:00:00Z', assignedToUserId:null}),
            ticket({id:'old', number:2, title:'Core backup follow-up', priority:'critical', responseDeadline:'2026-12-06T11:00:00Z', assignedToUserId:null}),
            ticket({id:'waiting', number:5, title:'Awaiting rack photos', status:'waiting_on_client'}),
            ticket({id:'soon', number:6, title:'Website follow-up', responseDeadline:'2026-12-06T12:00:30Z'}),
          ];
          export const getActiveTenantId=()=> 'test-site';
          const previousFetch=window.fetch;
          window.fetch=async(path,options)=>{
            if(!String(path).startsWith('/api/modules/techdeck/tickets/'))return previousFetch(path,options);
            const id=String(path).split('/')[5],body=JSON.parse(options.body);
            const row=fixtures.find(ticket=>ticket.id===id);
            window.lastTicketWrite={id,body,tenant:options.headers['X-Tenant-Id']};
            if(!row||body.expectedVersion!==row.version||options.headers['X-Tenant-Id']!=='test-site')return {ok:false,json:async()=>({error:'Ticket changed'})};
            fixtures=fixtures.map(ticket=>ticket.id===id?{...ticket,status:body.status,version:ticket.version+1}:ticket);
            return {ok:true,json:async()=>fixtures.find(ticket=>ticket.id===id)};
          };
          window.confirm=()=>true;
          export const moduleShellApi = {techdeck:{list: async () => ({tickets:fixtures})}};
        `};
      });
    }}],
  });
  await page.setViewportSize({width:390,height:844});
  await page.clock.install({time:new Date('2026-12-06T12:00:00Z')});
  await page.setContent('<main></main>');
  await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  const composer=page.getByText('New ticket',{exact:true});
  const draft=page.getByTestId('techdeck-ticket-title');
  await expect(draft).toBeHidden();
  await composer.focus();
  await page.keyboard.press('Enter');
  await draft.fill('Printer test draft');
  await composer.click();
  await expect(draft).toBeHidden();
  await page.getByRole('button',{name:'Create technician ticket',exact:true}).click();
  await expect(draft).toHaveValue('Printer test draft');
  await composer.click();
  await page.getByRole('button',{name:'Go to ticket list',exact:true}).click();
  await expect(page.getByLabel('Ticket filters')).toBeFocused();
  const lanes=page.getByRole('group',{name:'Ticket triage lanes'});
  const list=page.getByTestId('techdeck-ticket-list');
  await lanes.getByRole('button',{name:'My active tickets 3'}).click();
  await expect(list.getByRole('heading')).toHaveText(['#3 Meeting room tablet','#5 Awaiting rack photos','#6 Website follow-up']);
  const overdue=lanes.getByRole('button',{name:'Overdue 2'});
  await overdue.click();
  await expect(overdue).toHaveAttribute('aria-pressed','true');
  await expect(list.getByRole('heading')).toHaveText(['#2 Core backup follow-up','#3 Meeting room tablet']);
  await page.getByTestId('techdeck-ticket-status-old').selectOption('resolved');
  await expect(lanes.getByRole('button',{name:'Overdue 1'})).toHaveAttribute('aria-pressed','true');
  expect(await page.evaluate(()=>(window as any).lastTicketWrite)).toEqual({id:'old',body:{status:'resolved',expectedVersion:1},tenant:'test-site'});
  await expect(list.getByRole('heading')).toHaveText(['#3 Meeting room tablet']);
  await page.clock.fastForward(60_000);
  await expect(list.getByRole('heading')).toHaveText(['#3 Meeting room tablet','#6 Website follow-up']);
  await lanes.getByRole('button',{name:'Waiting on client 1'}).click();
  await expect(list.getByRole('heading')).toHaveText(['#5 Awaiting rack photos']);
  await lanes.getByRole('button',{name:'Unassigned 0'}).click();
  await expect(page.getByText('No tickets match this view')).toBeVisible();
  await page.getByRole('button',{name:'Clear filters'}).click();
  await expect(list.getByRole('heading')).toHaveCount(5);
  await page.screenshot({path:test.info().outputPath('techdeck-mobile-triage.png'),fullPage:true});
});


test('opening a CallCommand or other exact ticket link never substitutes a stale or different ticket', async ({ page }) => {
  const web=resolve(import.meta.dirname,'..');
  const bundle=await build({
    stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import Queue from './src/components/module-shells/TechDeckTicketQueue';
      createRoot(document.querySelector('main')).render(<Queue tenantKey="test-site" currentUserId="tech" canWriteTickets={false} canManageTickets recordId="target"/>);
    `},bundle:true,write:false,outdir:resolve(web,'test-results/fixture'),jsx:'automatic',
    define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'exact-ticket-fixture',setup(plugin){
      plugin.onResolve({filter:/^@\/lib\/auth$|^\.\/OutcomeWorkflowAction$/},args=>({path:args.path,namespace:'fixture'}));
      plugin.onLoad({filter:/.*/,namespace:'fixture'},args=>{
        if(args.path==='./OutcomeWorkflowAction')return {contents:'export default function Outcome({aggregateId}){return "Training source: "+aggregateId;}'};
        return {contents:`
          const base={tenantId:'test-site',priority:'medium',status:'open',assignedToUserId:'tech',version:2,createdAt:'2026-12-06T08:00:00Z'};
          const exact={...base,id:'target',number:42,title:'Exact call follow-up'};
          const stale={...exact,title:'Stale call summary',version:1};
          const other={...base,id:'other',number:43,title:'Different closed ticket',status:'resolved'};
          export const getActiveTenantId=()=> 'test-site';
          export const moduleShellApi={techdeck:{list:async()=>({tickets:[stale,other]}),get:async()=>{if(window.exactMode==='denied')throw Error('Forbidden');return window.exactMode==='wrong'?other:exact;}}};
        `};
      });
    }}],
  });
  await page.setViewportSize({width:390,height:844});
  await page.setContent('<main></main>');
  await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  const context=page.getByTestId('techdeck-ticket-route-context'),list=page.getByTestId('techdeck-ticket-list');
  await expect(context).toHaveAttribute('data-found','true');
  await expect(list.getByText('Exact call follow-up',{exact:false})).toBeVisible();
  await expect(list.getByText('Stale call summary')).toHaveCount(0);
  await expect(page.getByText('Training source: other')).toHaveCount(0);
  for(const mode of ['denied','wrong'] as const){
    await page.evaluate(mode=>{(window as any).exactMode=mode;},mode);
    await page.getByRole('button',{name:'Refresh ticket queue'}).click();
    await expect(context).toHaveAttribute('data-found','false');
    await expect(list.getByText('Stale call summary')).toHaveCount(0);
    await expect(list.getByText('Exact call follow-up',{exact:false})).toHaveCount(0);
    await expect(list.getByText('Different closed ticket',{exact:false})).toBeVisible();
    await expect(page.getByText('Training source: other')).toHaveCount(0);
  }
  await page.evaluate(()=>{(window as any).exactMode='ok';});
  await page.getByRole('button',{name:'Retry exact ticket'}).click();
  await expect(context).toHaveAttribute('data-found','true');
  await expect(list.getByText('Exact call follow-up',{exact:false})).toBeVisible();
});
