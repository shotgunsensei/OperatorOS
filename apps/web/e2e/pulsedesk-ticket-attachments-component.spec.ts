import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';

test('attachment recovery keeps the draft; saved queue views recall the exact filters', async ({ page }) => {
  const web = resolve(import.meta.dirname, '..');
  const bundle = await build({
    stdin: { resolveDir: web, loader: 'tsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import Workspace from './src/components/module-shells/PulseDeskServiceDeskWorkspace';
      createRoot(document.querySelector('main')).render(<Workspace tenantKey="synthetic" canWriteModule canManageModule={false}
        view="tickets" requestHref={id => '/tickets/'+id} routeHref={path => '/pulsedesk'+path}/>);
    ` },
    bundle: true, write: false, outdir: resolve(web, 'test-results/fixture'),
    jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'pulsedesk-ticket-fixture', setup(plugin) {
      plugin.onResolve({ filter: /^@\/lib\/auth$|^@\/components\/AuthProvider$|^next\/(navigation|link)$|^\.\/OutcomeWorkflowAction$/ }, args => ({ path: args.path, namespace: 'fixture' }));
      plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, args => {
        if (args.path === '@/components/AuthProvider') return { contents: 'const user={id:"fixture-agent"},captureIdentity=()=>()=>true;export const useAuth=()=>({user,captureIdentity})' };
        if (args.path === 'next/navigation') return { contents: 'export function usePathname(){return "/pulsedesk/tickets"}' };
        if (args.path === 'next/link') return { contents: 'export default function Link(props){return <a {...props}/>}', loader: 'jsx', resolveDir: web };
        if (args.path === './OutcomeWorkflowAction') return { contents: 'export default function Action(){return null}' };
        return { contents: `
          const ticket = {id:'fixture',tenantId:'synthetic', humanId:'PD-47', summary:'Replace the office scanner', category:'equipment', ticketTypeKey:'service_request', locationLabel:null, status:'assigned', version:1, priority:'high', sla:{state:'healthy'}};
          const filteredTicket = { ...ticket,id:'waiting',humanId:'PD-51',summary:'Check overnight facilities handoff',status:'in_progress' };
          let attempts=0;
          export const getActiveTenantId=()=> 'synthetic'; export const moduleShellApi={pulsedesk:{
            listServiceTickets: async query => {
              const p = new URLSearchParams(query);
              const isRecall = p.get('status') === 'in_progress' && p.get('priority') === 'high'
                && p.get('search') === 'overnight' && p.get('sort') === 'createdAt' && p.get('direction') === 'asc';
              const isDefault = p.get('sort') === 'updatedAt' && p.get('direction') === 'desc'
                && !p.has('status') && !p.has('priority') && !p.has('search');
              const tickets = p.get('workScope') === 'mine-open' ? [ticket] : isRecall ? [filteredTicket] : isDefault ? [ticket, filteredTicket] : [];
              return {tickets,pagination:{total:tickets.length}};
            },
            transitionServiceTicket:async(id,action,version)=>{
              if(id!==ticket.id||version!==ticket.version||action!=='in_progress')throw Error('unexpected transition');
              ticket.status=action;ticket.version++;window.fixtureStatusChanges=(window.fixtureStatusChanges||0)+1;return {...ticket};
            },
            getServiceTicket: async id => ({ ticket:id==='waiting'?filteredTicket:ticket, capabilities:{canViewInternal:true}, messages:[
              {id:'message', visibility:'requester', body:'Paper feeder fails after page two.'}
            ], events:[] }),
            listTicketAttachments: async (id, group) => {
              if (group==='requester') return [{id:'r',originalName:'scanner-checklist.txt'}];
              if (++attempts===1) {await new Promise(resolve => setTimeout(resolve, 800)); throw new Error('Synthetic outage');}
              return [{id:'i',originalName:'internal-repair-note.txt'}];
            },
            getServiceConfiguration: async () => ({departments:[],queues:[],teams:[],slaPolicies:[],defaults:{statuses:['assigned','in_progress'],priorities:['high','normal'],categories:[],types:[]}}),
            listServiceAssets: async () => ({assets:[]}),
            listServiceClients: async () => ({organizations:[]}),
            listServiceFacilities: async () => ({sites:[]}),
            listSavedViews: async () => ({savedViews:[
              {id:'handoff',name:'Overnight handoff',shared:true,filters:{search:'overnight',status:'in_progress',priority:'high'},sort:{field:'createdAt',direction:'asc'}},
              {id:'archived',name:'Archive review',shared:false,filters:{includeArchived:true},sort:{field:'updatedAt',direction:'desc'}}
            ]}),
            listAssignees: async () => ({assignees:[]}),
            listServiceContacts: async () => ({contacts:[]}),
          }};
        ` };
      });
    }}],
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.setContent('<main></main>');
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text });
  await page.getByRole('button', { name: /Replace the office scanner/ }).click();
  const ticket = page.getByTestId('pulsedesk-ticket-workspace');
  await expect(ticket).toBeFocused();
  const stages=ticket.getByRole('region',{name:'Current request status'});
  await expect(stages).toContainText('assigned');await expect(stages).toContainText('high');
  const files = ticket.getByRole('region', { name: 'Ticket attachments' });
  await expect(ticket.getByText('Paper feeder fails after page two.')).toBeVisible();
  const reply = ticket.getByRole('textbox', { name: 'Requester-visible operational reply' });
  await reply.fill('Replacement booked for tomorrow.');
  await expect(files.getByText('Internal attachments unavailable.')).toBeVisible();
  await expect(files.getByText('scanner-checklist.txt')).toBeVisible();
  await expect(files.getByText('No attachments.')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('pulsedesk-attachment-fallback-mobile.png'), fullPage: true });
  await files.getByRole('button', { name: 'Retry attachments' }).click();
  await expect(files.getByText('internal-repair-note.txt')).toBeVisible();
  await expect(files.getByText('Internal attachments unavailable.')).toHaveCount(0);
  await expect(reply).toHaveValue('Replacement booked for tomorrow.');
  const links=ticket.getByRole('navigation',{name:'Selected request work sections'});
  await links.getByRole('button',{name:'Shift handoff'}).click();
  await expect(page.locator('#pds-shift-handoff')).toBeFocused();
  await expect(ticket.getByRole('region',{name:'Handoff work sequence'})).toContainText('Check and read the latest handoff');
  await links.getByRole('button',{name:'Conversation'}).click();
  await expect(page.locator('#pds-conversation')).toBeFocused();
  await expect(reply).toHaveValue('Replacement booked for tomorrow.');
  await ticket.getByRole('button',{name:'Return to queue'}).click();
  await expect(page.locator('#pds-ticket-queue')).toBeFocused();

  const saved = page.getByRole('group', { name: 'Saved request views' });
  await expect(saved.getByText('Archive review (uses filters unavailable here)')).toBeVisible();
  await expect(saved.getByRole('button', { name: /Archive review/ })).toHaveCount(0);
  const overnight = saved.getByRole('button', { name: /Overnight handoff/ });
  await overnight.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Ticket queue (1)' })).toBeVisible();
  await expect(overnight).toBeFocused();
  await expect(overnight).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('searchbox', { name: 'Search requests' }).or(page.getByRole('textbox', { name: 'Search requests' }))).toHaveValue('overnight');
  await expect(page.getByRole('button', { name: /Check overnight facilities handoff/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Replace the office scanner/ })).toHaveCount(0);
  await saved.getByRole('button', { name: 'All requests' }).click();
  await expect(page.getByRole('heading', { name: 'Ticket queue (2)' })).toBeVisible();
  await expect(saved.getByRole('button', { name: 'All requests' })).toBeFocused();
  await page.getByRole('button',{name:'My open assigned requests'}).click();
  await expect(page.getByRole('heading',{name:'Ticket queue (1)'})).toBeVisible();
  await page.getByRole('button',{name:/Replace the office scanner/}).click();
  const work=page.getByRole('region',{name:'Operational next action'});
  await work.getByLabel('Next operational status').selectOption('in_progress');
  await work.getByRole('button',{name:'Review work status change'}).click();
  await expect(work.getByRole('group',{name:'Review exact ticket work status'})).toContainText('PD-47: assigned to in progress');
  expect(await page.evaluate(()=>(window as any).fixtureStatusChanges??0)).toBe(0);
  await work.getByRole('button',{name:'Confirm work status'}).click();
  await expect(page.getByTestId('pulsedesk-ticket-workspace')).toContainText('in progress');
  expect(await page.evaluate(()=>(window as any).fixtureStatusChanges)).toBe(1);

});

