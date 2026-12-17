import { expect, test, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const web = resolve(import.meta.dirname, '..');
const origin = 'https://snapproof-guide.test';
const mediaPath = '/media/operatoros/workflows/snapproofos';
let script: string;
let css: string;

test.beforeAll(async () => {
  const output = await build({
    stdin: { resolveDir: web, loader: 'tsx', contents: `
      import React, {useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import Field from './src/components/module-shells/SnapProofFieldWorkspace';
      function Example() {
        const [tab, setTab] = useState('templates');
        const [job, setJob] = useState(null);
        return <>
          <button onClick={() => setTab('capture')}>Open Mobile Capture</button>
          <Field tab={tab} selectedJobId={job} onSelectJob={setJob} canWrite={location.hash !== '#viewer'}/>
        </>;
      }
      createRoot(document.querySelector('main')).render(<Example/>);
    ` },
    bundle: true, write: false, outdir: resolve(web, 'test-results/snapproof-component'), jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'offline-synthetic-fixture', setup(plugin) {
      const transport = /^@\/lib\/auth$|^@\/components\/(AuthProvider|TenantProvider)$|^@\/lib\/snapproof-offline-queue$|^\.\/(OutcomeWorkflowAction|SharedCustomerPicker)$/;
      plugin.onResolve({ filter: transport }, args => ({ path: args.path, namespace: 'fixture' }));
      plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, args => {
        if (args.path.endsWith('AuthProvider')) return { contents: 'const user={id:"fixture-user"},captureIdentity=()=>()=>true; export const useAuth=()=>({user,loading:false,captureIdentity})' };
        if (args.path.endsWith('TenantProvider')) return { contents: 'export const useTenant=()=>({activeTenant:{id:"fixture-tenant"},loading:false})' };
        if (args.path.endsWith('snapproof-offline-queue')) return { contents: 'export const listSnapProofCaptures=async()=>({items:[]}), queueSnapProofCapture=async()=>{}, reconcileSnapProofCaptures=async()=>({completed:0}), sameSnapProofCaptureScope=()=>true;' };
        if (args.path.startsWith('./')) return { contents: 'export default function Unused(){return null}' };
        return { resolveDir: web, contents: `
          import {snapProofStarterTemplates} from '../api/src/lib/snapproof-starter-templates.ts';
          export const getActiveTenantId=()=> 'fixture-tenant';
          const templates=snapProofStarterTemplates.map(({default_job_type,is_system,...item})=>({...item,defaultJobType:default_job_type,isSystem:is_system}));
          let jobs=[
            {id:'wrong',title:'Demo outlet inspection',reference:'SP-DEMO-02',status:'draft',proofStatus:'draft'},
            {id:'boiler',title:'Demo boiler repair',reference:'SP-DEMO-01',status:'draft',proofStatus:'draft'},
          ];
          export const moduleShellApi={snapproofos:{
            templates:async()=>({templates}),
            jobs:async()=>({jobs}),
            job:async id=>({job:jobs.find(job=>job.id===id),files:[]}),
            applyTemplate:async (jobId,templateId)=>{
              if(jobId!=='boiler'||templateId!=='builtin-sp-warranty-1')throw Error('Wrong fixture selection');
              const template=templates.find(item=>item.id===templateId);
              jobs=jobs.map(job=>job.id===jobId?{...job,templateId,sourceContext:{templateSections:template.sections}}:job);
              return {job:jobs.find(job=>job.id===jobId),template};
            },
          }};
        ` };
      });
    } }],
  });
  script = output.outputFiles.find(file => file.path.endsWith('.js'))!.text;
  css = output.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? '';
});

async function mount(page: Page, hash = '') {
  const imageRequests: string[] = [];
  await page.route('**/*', route => route.abort());
  await page.route(origin+'/', route => route.fulfill({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width"><style>body{background:#101216;color:#f5f5f5;font-family:Arial,sans-serif;margin:16px}button,select{font-family:inherit}</style><main></main>' }));
  await page.route(origin+mediaPath+'/*', async route => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1)!;
    imageRequests.push(name);
    await route.fulfill({ body: await readFile(resolve(web, 'public'+mediaPath, name)), contentType:'image/webp' });
  });
  await page.goto(origin+'/'+hash);
  if (css) await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: script });
  await expect(page.getByRole('button',{name:/Warranty repair/})).toBeVisible();
  return imageRequests;
}

test('capture real phone UI crops using only synthetic fixture data',async ({page})=>{
  await page.setViewportSize({width:390,height:844});
  await mount(page);
  const warranty=page.getByRole('button',{name:/Warranty repair/});
  await warranty.click();
  await expect(warranty).toHaveAttribute('aria-pressed','true');
  await warranty.screenshot({path:test.info().outputPath('choose.png')});
  const apply=page.getByRole('button',{name:'Apply template'});
  await expect(apply).toBeDisabled();
  await page.getByLabel('Job to update').selectOption('boiler');
  await apply.click();
  const receipt=page.getByRole('status').filter({hasText:'Guide attached'});
  await expect(receipt).toContainText('Demo boiler repair');
  await page.getByTestId('snapproof-template-attach').screenshot({path:test.info().outputPath('attach.png')});
  await page.getByRole('button',{name:'Open Mobile Capture'}).click();
  await page.getByLabel('Job',{exact:true}).selectOption('boiler');
  await page.getByText('What to capture for this job',{exact:true}).click();
  const capture=page.getByTestId('snapproof-capture-guide');
  await expect(capture).toContainText('Reported fault');
  await capture.screenshot({path:test.info().outputPath('capture.png')});
});

for(const width of [390,1280]) {
  test(`optional keyboard guide loads readable crops for viewers at ${width}px`,async ({page})=>{
    await page.setViewportSize({width,height:844});
    const requests=await mount(page,'#viewer');
    const guide=page.getByTestId('snapproof-template-help');
    const summary=guide.locator('summary');
    await expect(guide).not.toHaveAttribute('open');
    await expect(guide.locator('img')).toHaveCount(0);
    expect(requests).toEqual([]);
    await summary.focus();
    await page.keyboard.press('Enter');
    await expect(guide).toHaveAttribute('open','');
    await expect(summary).toBeFocused();
    await expect(guide.getByText('Synthetic practice records')).toBeVisible();
    const images=guide.locator('img');
    await expect(images).toHaveCount(3);
    for(const image of await images.all()) {
      await image.scrollIntoViewIfNeeded();
      await expect.poll(()=>image.evaluate((img:HTMLImageElement)=>img.complete&&img.naturalWidth>0)).toBe(true);
    }
    expect(requests.sort()).toEqual(['attach.webp','capture.webp','choose.webp']);
    await expect(page.getByText('Read-only field workspace')).toBeVisible();
    await expect(page.getByRole('button',{name:'Apply template'})).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await summary.focus();
    await page.keyboard.press('Enter');
    await expect(guide).not.toHaveAttribute('open');
  });
}
