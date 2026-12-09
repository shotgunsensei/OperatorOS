import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
let bundle: string;
test.use({ timezoneId: 'America/New_York' });

test.beforeAll(async () => {
  const result = await build({
    stdin: { resolveDir: root, loader: 'tsx', contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import TechDeckOperations from './src/components/module-shells/TechDeckOperations';
      createRoot(document.querySelector('main')).render(<TechDeckOperations area="time" tenantKey="fixture" canWrite canApprove={false}/>);
    ` },
    bundle: true, write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'time-only-fixture', setup(plugin) {
      plugin.onResolve({ filter: /^@\/lib\/auth$|^\.\/TechDeckDocumentEditor$/ }, args => ({ path: args.path, namespace: 'fixture' }));
      plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({
        contents: args.path === './TechDeckDocumentEditor' ? 'export default function UnusedEditor(){return null}' : `
          export const directoryApi={};
          export const moduleShellApi={techdeck:{
            getWorkspace: async()=>({configurationItems:[],documents:[],reports:[],timeEntries:[]}),
            addTime: async data=>{window.timePayload=data;return {ok:true}}
          }};
        `,
      }));
    } }],
  });
  bundle = result.outputFiles[0].text;
});

const cases = [
  ['winter', '2026-12-06T14:00:00.000Z', '2026-12-06T09:00', '2026-12-06T10:15', '2026-12-06T15:15:00.000Z'],
  ['summer', '2026-07-06T13:00:00.000Z', '2026-07-06T09:00', '2026-07-06T10:15', '2026-07-06T14:15:00.000Z'],
  ['second autumn hour', '2026-11-01T06:30:00.000Z', '2026-11-01T01:30', '2026-11-01T03:00', '2026-11-01T08:00:00.000Z'],
];
for (const [label, instant, local, editedLocal, editedUtc] of cases) {
  test(`technician time uses local wall time and sends the correct instant: ${label}`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(instant));
    await page.setContent('<main></main>');
    await page.addScriptTag({ content: bundle });
    const field = page.getByLabel('Work date and time');
    const submit = page.getByRole('button', { name: 'Log time' });
    const sent = () => page.evaluate(() => (window as Window & { timePayload?: { workedAt: string } }).timePayload?.workedAt);
    await expect(field).toHaveValue(local);
    await submit.click();
    await expect.poll(sent).toBe(instant);
    await field.fill(editedLocal);
    await submit.click();
    await expect.poll(sent).toBe(editedUtc);
  });
}
