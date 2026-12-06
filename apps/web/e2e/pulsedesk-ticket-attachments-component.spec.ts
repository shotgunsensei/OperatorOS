import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';

test('an attachment outage does not block ticket work or discard the reply draft', async ({ page }) => {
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
      plugin.onResolve({ filter: /^@\/lib\/auth$|^next\/(navigation|link)$|^\.\/OutcomeWorkflowAction$/ }, args => ({ path: args.path, namespace: 'fixture' }));
      plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, args => {
        if (args.path === 'next/navigation') return { contents: 'export function usePathname(){return "/pulsedesk/tickets"}' };
        if (args.path === 'next/link') return { contents: 'export default function Link(props){return <a {...props}/>}', loader: 'jsx', resolveDir: web };
        if (args.path === './OutcomeWorkflowAction') return { contents: 'export default function Action(){return null}' };
        return { contents: `
          const ticket = {id:'fixture', humanId:'PD-47', summary:'Replace the office scanner', status:'open', priority:'high', sla:{state:'healthy'}};
          let attempts=0;
          export const moduleShellApi={pulsedesk:{
            listServiceTickets: async () => ({tickets:[ticket],pagination:{total:1}}),
            getServiceTicket: async () => ({ ticket, capabilities:{canViewInternal:true}, messages:[
              {id:'message', visibility:'requester', body:'Paper feeder fails after page two.'}
            ], events:[] }),
            listTicketAttachments: async (id, group) => {
              if (group==='requester') return [{id:'r',originalName:'scanner-checklist.txt'}];
              if (++attempts===1) {await new Promise(resolve => setTimeout(resolve, 800)); throw new Error('Synthetic outage');}
              return [{id:'i',originalName:'internal-repair-note.txt'}];
            },
            getServiceConfiguration: async () => null,
            listServiceAssets: async () => ({assets:[]}),
            listServiceClients: async () => ({organizations:[]}),
            listServiceFacilities: async () => ({sites:[]}),
            listSavedViews: async () => ({savedViews:[]}),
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
});

