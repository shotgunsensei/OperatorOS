import { expect, test, type Page } from '@playwright/test';
import { build } from 'esbuild';
import {createHash} from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { resolveCoreModuleDeepLink } from '../src/app/modules/[slug]/[...path]/route-map';
import { resolveSnapProofRoute } from '../src/components/module-shells/SnapProofRoute.contract';

const web = resolve(import.meta.dirname, '..');
const origin = 'https://snapproof-guide.test';
const mediaPath = '/media/operatoros/workflows/snapproofos';
let script: string;
let css: string;

test.beforeAll(async () => {
  // Use the real shared palette without importing the unrelated Next app shell
  // into this isolated browser fixture. The field components remain real.
  const palette=readFileSync(resolve(web,'src/components/SaasLayout.tsx'),'utf8').match(/const colors = \{[\s\S]*?\n\};/)?.[0];
  if(!palette)throw Error('Canonical palette not found');
  const output = await build({
    stdin: { resolveDir: web, loader: 'tsx', contents: `
      import React, {useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import Field from './src/components/module-shells/SnapProofFieldWorkspace';
      function Example() {
        const [tab, setTab] = useState(location.hash.startsWith('#report-') ? 'reports' : location.hash==='#guide-closeout'?'jobs':location.hash==='#finding-review'?'work':['#unavailable','#guided-capture'].includes(location.hash) ? 'capture' : 'templates');
        const [job, setJob] = useState(location.hash.startsWith('#report-')||['#guide-closeout','#finding-review'].includes(location.hash) ? 'boiler' : location.hash === '#unavailable' ? 'unavailable' : location.hash==='#guided-capture'?'boiler':null);
        return <>
          <button onClick={() => setTab('capture')}>Open Mobile Capture</button>
          <Field tab={tab} selectedJobId={job} onSelectJob={setJob} onOpenCapture={id=>{setJob(id);setTab('capture')}} canWrite={location.hash !== '#viewer'} canManage={['#custom-guide','#edit-guide','#guide-closeout','#finding-review'].includes(location.hash)}/>
        </>;
      }
      createRoot(document.querySelector('main')).render(<Example/>);
      window.snapProofFixtureBootstrapped=true;
    ` },
    bundle: true, write: false, outdir: resolve(web, 'test-results/snapproof-component'), jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'offline-synthetic-fixture', setup(plugin) {
      plugin.onResolve({filter:/components[\\/]SaasLayout(?:\.tsx)?$/},()=>({path:'palette',namespace:'fixture-palette'}));
      plugin.onLoad({filter:/.*/,namespace:'fixture-palette'},()=>({loader:'js',contents:'export '+palette}));
      const transport = /^@\/lib\/auth$|^(?:@\/components\/|\.\/)(AuthProvider|TenantProvider)$|^@\/lib\/snapproof-offline-queue$|^\.\/(OutcomeWorkflowAction|SharedCustomerPicker)$/;
      plugin.onResolve({ filter: transport }, args => ({ path: args.path, namespace: 'fixture' }));
      plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, args => {
        if (args.path.endsWith('AuthProvider')) return { contents: 'const user={id:"fixture-user"},captureIdentity=()=>()=>true; export const useAuth=()=>({user,loading:false,captureIdentity})' };
        if (args.path.endsWith('TenantProvider')) return { contents: 'export const useTenant=()=>({activeTenant:{id:"fixture-tenant"},loading:false})' };
        if (args.path.endsWith('snapproof-offline-queue')) return { contents: 'export const listSnapProofCaptures=async()=>({items:[]}), queueSnapProofCapture=async item=>{window.guidedQueued=item}, reconcileSnapProofCaptures=async()=>({completed:0}), sameSnapProofCaptureScope=()=>true,exactSnapProofGuidePin=(a,b)=>JSON.stringify(a)===JSON.stringify(b),recoverableSnapProofGuidePin=()=>false,prepareSnapProofGuideRecovery=async()=>{};' };
        if (args.path === './OutcomeWorkflowAction') return { resolveDir: web, loader: 'jsx', contents: `
          export default function Preview({actionLabel, aggregateId, payload}) {
            return <button data-report={aggregateId} data-job={payload.tradeFlowJobId}>{actionLabel}</button>;
          }
        ` };
        if (args.path.startsWith('./')) return { contents: 'export default function Unused(){return null}' };
        return { resolveDir: web, contents: `
          import {snapProofStarterTemplates} from '../api/src/lib/snapproof-starter-templates.ts';
          export const getActiveTenantId=()=> 'fixture-tenant';
          export const modulesApi={list:async()=>{throw Error('Unrelated workspace listing is unavailable in this isolated fixture')}};
          const templates=snapProofStarterTemplates.map(({default_job_type,is_system,...item})=>({...item,defaultJobType:default_job_type,isSystem:is_system}));
          if(location.hash==='#edit-guide')templates.push({id:'00000000-0000-4000-8000-000000000001',name:'Warehouse guide revision',description:'Reusable instructions',defaultJobType:'field_service',icon:'clipboard',isSystem:false,version:1,sections:[{key:'before',label:'Before',guidance:'Observe baseline'},{key:'after',label:'After',guidance:'Observe result'}]});
          let jobs=[
            {id:'wrong',title:'Demo outlet inspection',reference:'SP-DEMO-02',status:'draft',proofStatus:'draft',version:2},
            {id:'boiler',title:'Demo boiler repair',reference:'SP-DEMO-01',status:'draft',proofStatus:'draft',version:7,
              ...(location.hash==='#replacement'?{templateId:'builtin-sp-install-1',jobType:'installation'}:{}),
              ...(location.hash==='#guide-closeout'?{templateId:'builtin-sp-install-1',jobType:'installation',status:'in_progress',sourceContext:{templateVersion:1,templateSections:templates.find(t=>t.id==='builtin-sp-install-1').sections}}:{}),
              ...(location.hash==='#guided-capture'?{templateId:'builtin-sp-install-1',jobType:'installation',sourceContext:{templateVersion:1,templateSections:templates.find(t=>t.id==='builtin-sp-install-1').sections}}:{}),
              ...(location.hash==='#edit-guide'?{templateId:templates.at(-1).id,jobType:'field_service',sourceContext:{templateVersion:1,templateName:templates.at(-1).name,templateSections:templates.at(-1).sections}}:{}),
              ...(location.hash.startsWith('#report-handoff-')?{sourceContext:{sourceModule:'tradeflowkit',jobId:'b9000000-0000-4000-8000-000000000001'}}:{})},
          ];
          let findingRows=[];
          const linkedFiles=[{id:'original-file',caseId:'boiler',title:'Before file',originalName:'before.pdf',scanStatus:'clean',status:'captured',version:1,attachmentSha256:'a'.repeat(64)},{id:'fix-file',caseId:'boiler',title:'Correction file',originalName:'after.pdf',scanStatus:'clean',status:'captured',version:1,attachmentSha256:'b'.repeat(64)}];
          export const moduleShellApi={snapproofos:{
            templates:async()=>({templates}),
            createTemplate:async payload=>{window.customGuideWrites=(window.customGuideWrites??0)+1;const existing=templates.find(t=>t.id===payload.templateId);if(!existing)templates.push({...payload,id:payload.templateId,isSystem:false,version:1});throw Error('Synthetic lost response');},
            updateTemplate:async(id,payload)=>{window.guideEdits=(window.guideEdits??0)+1;const guide=templates.find(t=>t.id===id);if(!guide||guide.version!==payload.expectedVersion)throw Error('Wrong guide revision');Object.assign(guide,{name:payload.name,description:payload.description,defaultJobType:payload.defaultJobType,sections:payload.sections,version:guide.version+1});throw Error('Synthetic lost edit response');},
            createJobFinding:async(id,p)=>{if(id!=='boiler'||p.evidenceId!=='original-file'||p.expectedEvidenceVersion!==1||p.expectedEvidenceSha256!=='a'.repeat(64))throw Error('Wrong original file pin');window.findingWrites=(window.findingWrites??0)+1;const f={...p,id:p.commandId,caseId:id,createdByUserId:p.expectedActorId,tenantId:p.expectedTenantId,status:'open',version:1};findingRows=[f];return {finding:f};},
            reviewFindingResolution:async(id,p)=>{if(id!==findingRows[0].id||p.evidenceId!=='fix-file'||p.expectedEvidenceVersion!==1||p.expectedEvidenceSha256!=='b'.repeat(64)||p.expectedVersion!==1||!p.confirmed)throw Error('Wrong corrective file pin');window.resolutionWrites=(window.resolutionWrites??0)+1;findingRows=[{...findingRows[0],status:'resolved',version:2,resolution:p.resolution,resolutionEvidence:{evidenceId:p.evidenceId,evidenceVersion:p.expectedEvidenceVersion}}];return {finding:findingRows[0],receiptId:'receipt',commandId:p.commandId};},
            customers:async()=>({customers:[]}),team:async()=>({members:[]}),
            jobs:async()=>({jobs}),
            guideReadiness:async id=>{const job=jobs.find(j=>j.id===id);window.guideChecks=(window.guideChecks??0)+1;const clean=window.guideChecks>1;return {jobId:id,version:job.version,jobStatus:job.status,proofStatus:job.proofStatus,templateId:job.templateId,templateVersion:1,templateName:'Installation handoff',steps:[{stepKey:'before',label:'Before the install',cleanCount:clean?1:0,otherCount:clean?0:1}],missing:clean?0:1,reviewDigest:(clean?'a':'b').repeat(64),canComplete:clean};},
            completeReviewedGuide:async (id,p)=>{window.guideCompletions=(window.guideCompletions??0)+1;if(id!=='boiler'||p.expectedVersion!==7||p.reviewDigest!=='a'.repeat(64)||!p.confirmed||p.expectedActorId!=='fixture-user'||p.expectedTenantId!=='fixture-tenant')throw Error('Wrong completion pin');jobs=jobs.map(j=>j.id===id?{...j,status:'completed',version:8}:j);return {jobId:id,receiptId:'receipt',commandId:p.commandId,expectedVersion:7,completedVersion:8,reviewDigest:p.reviewDigest,currentStatus:'completed'};},

            job:async id=>({job:jobs.find(job=>job.id===id),files:location.hash==='#finding-review'?linkedFiles:[],findings:findingRows,reports:location.hash.startsWith('#report-')?
              [{id:'approved-boiler',title:'Synthetic approved boiler report',status:'approved',version:3,contentHash:'a'.repeat(64)}]:[]}),
            listExports:async()=>{
              if(location.hash.startsWith('#report-handoff-')){
                const scenario=location.hash.slice('#report-handoff-'.length);
                const result=await moduleShellApi.snapproofos.createReportExport('approved-boiler','pdf');
                const exact={...result.export,caseId:'boiler'};
                if(scenario==='exact')return {exports:[exact]};
                if(scenario==='wrong-job')return {exports:[{...exact,caseId:'wrong'}]};
                if(scenario==='wrong-report')return {exports:[{...exact,reportId:'different-report'}]};
                if(scenario==='docx')return {exports:[{...exact,format:'docx',filename:'approved-boiler.docx',
                  contentType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}]};
                return {exports:[{...exact,exportHash:null}]};
              }
              if(location.hash!=='#report-history')return {exports:[]};
              const result=await moduleShellApi.snapproofos.createReportExport('approved-boiler','pdf');
              return {exports:[{...result.export,caseId:'boiler'},
                {...result.export,id:'a9000000-0000-4000-8000-000000000002',caseId:'different-job',filename:'different-job.pdf'},
                {id:'old-metadata',caseId:'boiler',reportId:'approved-boiler',format:'json'}]};
            },
            createReportExport:async (reportId,format)=>{
              if(reportId!=='approved-boiler'||format!=='pdf')throw Error('Unexpected export request');
              if(location.hash==='#report-recovery'){window.recoveryCreates=(window.recoveryCreates??0)+1;throw Error('Synthetic export response lost');}
              const blob=new Blob(['%PDF-1.4 synthetic unit fixture'],{type:'application/pdf'});
              const bytes=await blob.arrayBuffer();
              const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
              return {export:{id:'a9000000-0000-4000-8000-000000000001',
                reportId:location.hash==='#report-wrong-report'?'another-report':reportId,format,contentType:'application/pdf',
                filename:'approved-boiler.pdf',byteLength:blob.size,exportHash:hash}};
            },
            downloadExport:async id=>{
              window.exportRequests=(window.exportRequests??0)+1;
              if(id!=='a9000000-0000-4000-8000-000000000001')throw Error('Unexpected download reference');
              const value=['#report-wrong-bytes','#report-history'].includes(location.hash)?'%PDF-1.4 synthetic unit fixturE':'%PDF-1.4 synthetic unit fixture';
              return new Blob([value],{type:'application/pdf'});
            },
            applyTemplate:async (jobId,templateId,expectedVersion,expectedTemplateVersion)=>{
              window.applications=(window.applications??0)+1;
              if(jobId!=='boiler'||templateId!==(location.hash==='#food-close-guide'?'builtin-sp-food-shift-close-1':location.hash==='#edit-guide'?templates.at(-1).id:location.hash==='#custom-guide'?templates.find(t=>t.name==='Warehouse handoff custom')?.id:location.hash==='#delivery-guide'?'builtin-sp-delivery-condition-1':location.hash==='#network-guide'?'builtin-sp-network-closet-1':'builtin-sp-warranty-1'))throw Error('Wrong fixture selection');
              if(location.hash==='#replacement'&&expectedVersion!==7)throw Error('Wrong reviewed revision');
              window.guideSubmission={jobId,templateId,expectedVersion};
              const template=templates.find(item=>item.id===templateId);
              if(location.hash==='#edit-guide'&&(expectedTemplateVersion!==2||expectedVersion!==7))throw Error('Wrong guide or job version');
              jobs=jobs.map(job=>job.id===jobId?{...job,templateId,sourceContext:{templateSections:template.sections,...(location.hash==='#edit-guide'?{templateVersion:template.version,templateName:template.name}:{})}}:job);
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
  const bootstrapErrors:string[]=[];
  const captureBootstrapError=(error:Error)=>bootstrapErrors.push(error.message);
  page.on('pageerror',captureBootstrapError);
  try {
    await page.addScriptTag({ content: script });
    expect(await page.evaluate(()=> (window as any).snapProofFixtureBootstrapped===true),bootstrapErrors.join('\n')||'Actual template fixture did not initialize').toBe(true);
  } finally { page.off('pageerror',captureBootstrapError); }
  if (!['#unavailable','#guided-capture','#guide-closeout','#finding-review'].includes(hash) && !hash.startsWith('#report-')) await expect(page.getByRole('button',{name:/Warranty repair/})).toBeVisible();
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


test('open the exact saved job in Mobile Capture without applying the guide again', async ({page})=>{
  await page.setViewportSize({width:390,height:844});
  await mount(page);
  await page.getByRole('button',{name:/Warranty repair/}).click();
  await page.getByLabel('Job to update').selectOption('boiler');
  const open = page.getByRole('button',{name:'Open this job in Mobile Capture'});
  await expect(open).toHaveCount(0);
  await page.getByRole('button',{name:'Apply template'}).click();
  await expect(open).toBeEnabled();
  await open.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Job',{exact:true})).toHaveValue('boiler');
  await page.getByText('What to capture for this job',{exact:true}).click();
  await expect(page.getByTestId('snapproof-capture-guide')).toContainText('Reported fault');
  expect(await page.evaluate(() => (window as Window & { applications?: number }).applications)).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('an unavailable capture link does not choose a different job or accept an upload', async ({page})=>{
  await mount(page,'#unavailable');
  await expect(page.getByText('This job is unavailable. Choose a job from this workspace before capturing.')).toBeVisible();
  await expect(page.getByLabel('Job',{exact:true})).toHaveValue('');
  await expect(page.getByRole('button',{name:'Secure capture'})).toBeDisabled();
  await expect(page.getByTestId('snapproof-capture-guide')).toHaveCount(0);
  await page.getByLabel('Job',{exact:true}).selectOption('boiler');
  await expect(page.getByRole('button',{name:'Secure capture'})).toBeDisabled();
  await page.getByLabel('Camera, file, or voice note').setInputFiles({name:'synthetic-evidence.txt',mimeType:'text/plain',buffer:Buffer.from('Synthetic fixture only')});
  await expect(page.getByRole('button',{name:'Secure capture'})).toBeEnabled();
});


test('SnapProof host routing recognizes an exact capture job, not arbitrary child routes', () => {
  const id = '138a9533-4875-4f02-b431-0034513879bb';
  expect(resolveCoreModuleDeepLink('snapproofos', ['capture', id])?.sectionId).toBe('snapproofos-capture');
  expect(resolveSnapProofRoute(`/capture/${id}`)).toMatchObject({ area: 'capture', canonicalPath: '/capture', recordId: id });
  expect(resolveSnapProofRoute(`/modules/snapproofos/capture/${id}`)).toMatchObject({ area: 'capture', canonicalPath: '/capture', recordId: id });
  expect(resolveCoreModuleDeepLink('snapproofos', ['capture', 'wrong-id'])).toBeNull();
  expect(resolveCoreModuleDeepLink('snapproofos', ['capture', id, 'extra'])).toBeNull();
});


test('phone replaces only the explicitly reviewed job guide and retires review on selection change', async ({page})=>{
  await page.setViewportSize({width:390,height:844});
  await mount(page,'#replacement');
  await page.getByRole('button',{name:/Warranty repair/}).click();
  const job=page.getByLabel('Job to update');
  const open=page.getByRole('button',{name:'Review guide replacement'});
  const review=page.getByRole('region',{name:'Review guide replacement'});
  const confirm=review.getByRole('button',{name:'Replace guide on this job'});
  await job.selectOption('boiler');
  await open.click();
  await expect(review).toContainText('SP-DEMO-01 · Demo boiler repair');
  await expect(review).toContainText('Installation handoff');
  await expect(review).toContainText('Warranty repair');
  await expect(review).toContainText('Existing evidence stays in place');
  await expect(review.getByRole('heading')).toBeFocused();
  await job.selectOption('wrong');
  await expect(review).toHaveCount(0);
  await job.selectOption('boiler');
  await expect(review).toHaveCount(0);
  await open.click();
  await review.getByRole('button',{name:'Keep existing guide'}).click();
  await expect(review).toHaveCount(0);
  await expect(open).toBeFocused();
  expect(await page.evaluate(()=>Reflect.get(window,'applications')??0)).toBe(0);
  await open.click();
  await confirm.click();
  await expect(page.getByRole('status').filter({hasText:'Guide attached'})).toContainText('Demo boiler repair');
  expect(await page.evaluate(()=>Reflect.get(window,'guideSubmission'))).toEqual({jobId:'boiler',templateId:'builtin-sp-warranty-1',expectedVersion:7});
  expect(await page.evaluate(()=>Reflect.get(window,'applications'))).toBe(1);
});

for(const mode of ['exact','wrong-report','wrong-bytes'] as const)test('390px approved report export verifies the exact receipt and bytes: '+mode,async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await mount(page,'#report-'+mode);
  const triggers:string[]=[];
  page.on('download',download=>triggers.push(download.suggestedFilename()));
  const launch=page.getByRole('button',{name:'Create / download PDF',exact:true});
  await launch.click();
  if(mode==='exact'){
    await expect.poll(()=>triggers).toEqual(['approved-boiler.pdf']);
    await expect(page.getByRole('alert')).toHaveCount(0);
  }else{
    await expect(page.getByRole('alert')).toContainText(mode==='wrong-report'?'export receipt did not match':'did not match its verified checksum',{timeout:2500});
    expect(triggers).toEqual([]);
  }
  const requests=await page.evaluate(()=>Number((window as unknown as { exportRequests?: number }).exportRequests??0));
  expect(requests).toBe(mode==='wrong-report'?0:1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('interrupted report generation recovers a selected exact stored export without creating a duplicate',async({page})=>{
  await page.setViewportSize({width:390,height:844});await mount(page,'#report-recovery');
  const content='%PDF-1.4 synthetic unit fixture',hash=createHash('sha256').update(content).digest('hex');let reads=0;
  await page.route(/\/api\/modules\/snapproofos\/reports\/approved-boiler\/exports\?expectedVersion=3$/,async route=>{
    reads++;expect(route.request().method()).toBe('GET');expect(route.request().headers()['x-tenant-id']).toBe('fixture-tenant');
    return route.fulfill({headers:{'cache-control':'private, no-store'},json:{reportId:'approved-boiler',jobId:'boiler',reportVersion:3,truncated:false,exports:[{id:'a9000000-0000-4000-8000-000000000001',caseId:'boiler',reportId:'approved-boiler',format:'pdf',filename:'approved-boiler.pdf',contentType:'application/pdf',byteLength:Buffer.byteLength(content),exportHash:hash,createdAt:'2026-12-29T12:00:00Z'}]}});
  });
  const launch=page.getByRole('button',{name:'Create / download PDF',exact:true});await launch.click();await expect(page.getByRole('alert')).toContainText('Synthetic export response lost');await expect(launch).toBeDisabled();
  const recovery=page.getByRole('region',{name:'Recover stored approved report exports'});await recovery.getByRole('button',{name:'Find stored files for this report'}).click();await expect(recovery).toContainText(hash);
  const [download]=await Promise.all([page.waitForEvent('download'),recovery.getByRole('button',{name:'Recover stored PDF file'}).click()]);expect(download.suggestedFilename()).toBe('approved-boiler.pdf');
  await expect(launch).toBeEnabled();expect(reads).toBe(1);expect(await page.evaluate(()=>Number((window as any).recoveryCreates))).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('approved package checks exact selected report and artifact receipts before saving private bytes',async({page})=>{
  await page.setViewportSize({width:390,height:844});await mount(page,'#report-recovery');
  const pdfId='a9000000-0000-4000-8000-000000000001',docxId='a9000000-0000-4000-8000-000000000002',pdfHash='b'.repeat(64),docxHash='c'.repeat(64),reportHash='a'.repeat(64);
  const bytes=Buffer.concat([Buffer.from('504b0304','hex'),Buffer.from('synthetic package transport bytes')]),checksum=createHash('sha256').update(bytes).digest('hex');let attempts=0;
  await page.route(/\/api\/modules\/snapproofos\/reports\/approved-boiler\/exports\?expectedVersion=3$/,route=>route.fulfill({headers:{'cache-control':'private, no-store'},json:{reportId:'approved-boiler',jobId:'boiler',reportVersion:3,truncated:false,exports:[{id:pdfId,caseId:'boiler',reportId:'approved-boiler',format:'pdf',filename:'approved-boiler.pdf',contentType:'application/pdf',byteLength:42,exportHash:pdfHash,createdAt:'2026-12-28T12:00:00Z'},{id:docxId,caseId:'boiler',reportId:'approved-boiler',format:'docx',filename:'approved-boiler.docx',contentType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',byteLength:52,exportHash:docxHash,createdAt:'2026-12-28T12:01:00Z'}]}}));
  await page.route(/\/api\/modules\/snapproofos\/reports\/approved-boiler\/delivery-package\?/,route=>{attempts++;const request=route.request(),q=new URL(request.url()).searchParams;expect(request.method()).toBe('GET');expect(request.headers()['x-tenant-id']).toBe('fixture-tenant');expect(Object.fromEntries(q)).toEqual({expectedVersion:'3',expectedContentHash:reportHash,pdfId,pdfHash,docxId,docxHash});return route.fulfill({headers:{'content-type':'application/zip','cache-control':'private, no-store','x-snapproof-report-id':'approved-boiler','x-snapproof-report-version':'3','x-snapproof-report-sha256':reportHash,'x-snapproof-pdf-id':pdfId,'x-snapproof-pdf-sha256':pdfHash,'x-snapproof-docx-id':docxId,'x-snapproof-docx-sha256':docxHash,'x-snapproof-package-sha256':attempts===1?'0'.repeat(64):checksum},body:bytes});});
  const recovery=page.getByRole('region',{name:'Recover stored approved report exports'});await recovery.getByRole('button',{name:'Find stored files for this report'}).click();const panel=recovery.getByRole('region',{name:'Private approved report package'}),save=panel.getByRole('button',{name:'Download verified private ZIP'});await expect(save).toBeDisabled();await panel.getByLabel('Approved PDF',{exact:true}).selectOption(pdfId);await panel.getByLabel('Optional editable DOCX').selectOption(docxId);await expect(save).toBeDisabled();await panel.getByRole('checkbox').check();const downloads:string[]=[];page.on('download',d=>downloads.push(d.suggestedFilename()));await save.click();await expect(recovery.getByRole('alert')).toContainText('package integrity check failed');expect(downloads).toEqual([]);const [download]=await Promise.all([page.waitForEvent('download'),save.click()]);expect(download.suggestedFilename()).toBe('snapproof-approved-boiler-r3-private-package.zip');await expect(recovery.getByRole('status')).toContainText('Nothing was sent or shared');expect(attempts).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('stored exports require the same checksum and omit other jobs',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await mount(page,'#report-history');
  const triggers:string[]=[];
  page.on('download',download=>triggers.push(download.suggestedFilename()));
  await expect(page.getByText('Earlier export record')).toBeVisible();
  await expect(page.getByText('different-job.pdf')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Download verified file',exact:true})).toHaveCount(1);
  await page.getByRole('button',{name:'Download verified file',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('did not match its verified checksum');
  expect(triggers).toEqual([]);
});


for(const scenario of ['exact','wrong-job','wrong-report','docx','missing-checksum'] as const){
  test('TradeFlowKit handoff only offers the exact approved PDF: '+scenario,async({page})=>{
    await page.setViewportSize({width:390,height:844});
    await mount(page,'#report-handoff-'+scenario);
    await expect(page.getByRole('heading',{name:'Synthetic approved boiler report'})).toBeVisible();
    const review=page.getByRole('button',{name:'Review TradeFlowKit attachment',exact:true});
    if(scenario==='exact'){
      await expect(review).toHaveAttribute('data-report','approved-boiler');
      await expect(review).toHaveAttribute('data-job','b9000000-0000-4000-8000-000000000001');
    }else{
      await expect(page.getByText('Download the approved PDF first.',{exact:false})).toBeVisible();
      await expect(review).toHaveCount(0);
    }
    expect(await page.evaluate(()=>Reflect.get(window,'exportRequests'))).toBeUndefined();
  });
}

test('phone guide search clears an excluded selection and attaches one exact delivery guide',async ({page})=>{
  await page.setViewportSize({width:390,height:844});
  await mount(page,'#delivery-guide');
  const search=page.getByRole('textbox',{name:'Search capture guides'});
  await page.getByRole('button',{name:/Warranty repair/}).click();
  await page.getByLabel('Job to update').selectOption('boiler');
  await search.fill('delivery packaging');
  await expect(page.getByRole('status').filter({hasText:'1 of 23 capture guides'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Apply template'})).toHaveCount(0);
  await search.fill('no matching synthetic result');
  await expect(page.getByText('No capture guides match this search.')).toBeVisible();
  await page.getByRole('button',{name:'Clear search'}).click();
  await expect(page.getByRole('status').filter({hasText:'23 of 23 capture guides'})).toBeVisible();
  await search.fill('delivery packaging');
  await page.getByRole('button',{name:/Delivery condition/}).click();
  await expect(page.getByRole('button',{name:'Apply template'})).toBeDisabled();
  await page.getByLabel('Job to update').selectOption('boiler');
  await page.getByRole('button',{name:'Apply template'}).click();
  await expect(page.getByRole('status').filter({hasText:'Guide attached'})).toContainText('Delivery condition');
  expect(await page.evaluate(()=> (window as any).applications)).toBe(1);
  await page.getByRole('button',{name:/Open this job in Mobile Capture/}).click();
  await page.getByText('What to capture for this job',{exact:true}).click();
  await expect(page.getByTestId('snapproof-capture-guide')).toContainText('Packaging condition');
});

test('new network closet guide stays searchable and follows the exact selected job into capture', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mount(page, '#network-guide');
  const search = page.getByRole('textbox', { name: 'Search capture guides' });
  await search.fill('network closet');
  await expect(page.getByRole('status').filter({ hasText: '1 of 23 capture guides' })).toBeVisible();
  await page.getByRole('button', { name: /Network closet audit/ }).click();
  await expect(page.getByRole('button', { name: 'Apply template' })).toBeDisabled();
  await page.getByLabel('Job to update').selectOption('boiler');
  await page.getByRole('button', { name: 'Apply template' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Guide attached' })).toContainText('Network closet audit');
  expect(await page.evaluate(() => Reflect.get(window, 'guideSubmission'))).toEqual({ jobId: 'boiler', templateId: 'builtin-sp-network-closet-1', expectedVersion: 7 });
  await page.getByRole('button', { name: /Open this job in Mobile Capture/ }).click();
  await page.getByText('What to capture for this job', { exact: true }).click();
  const guide = page.getByTestId('snapproof-capture-guide');
  await expect(guide).toContainText('Rack and power inventory');
  await expect(guide).toContainText('Cable and port evidence');
  await expect(guide).toContainText('Changes and next technician');
});

test('administrator authors a reusable guide at 390px, recovers lost save response and applies actual section snapshot',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await mount(page,'#custom-guide');
  await page.getByRole('button',{name:'Build a custom capture guide'}).click();
  await page.getByLabel('Guide name').fill('Warehouse handoff custom');
  await page.getByLabel('Step 1 title').fill('Arrival');
  await page.getByLabel('Step 1 instructions').fill('Record visible starting condition');
  await page.getByRole('button',{name:'Add capture step'}).click();
  await page.getByLabel('Step 2 title').fill('Handoff');
  await page.getByLabel('Step 2 instructions').fill('Record checked items and remaining exceptions');
  await page.getByRole('button',{name:'Review reusable guide'}).click();
  await page.getByRole('button',{name:'Save organization capture guide'}).click();
  await expect(page.getByText('Reusable guide saved to this organization.',{exact:false})).toBeVisible();
  await page.getByRole('button',{name:/Warehouse handoff custom/}).click();
  await page.getByLabel('Job to update').selectOption('boiler');
  await page.getByRole('button',{name:'Apply template'}).click();
  await page.getByRole('button',{name:'Open this job in Mobile Capture'}).click();
  await page.getByText('What to capture for this job',{exact:false}).click();
  await expect(page.getByText('Record checked items and remaining exceptions')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await page.evaluate(()=>(window as any).customGuideWrites)).toBe(1);
});

test('industry category and search lead to the exact food-truck shift close guide and persisted Mobile Capture steps',async({page})=>{
 await page.setViewportSize({width:390,height:844});await mount(page,'#food-close-guide');
 await page.getByRole('button',{name:'Daily business operations',exact:true}).click();
 await expect(page.getByRole('button',{name:/Warranty repair/})).toHaveCount(0);
 await page.getByRole('textbox',{name:'Search capture guides'}).fill('stock cleanup');
 await page.getByRole('button',{name:/Food truck shift close evidence/}).click();
 await expect(page.getByRole('button',{name:'Apply template'})).toBeDisabled();
 await page.getByLabel('Job to update').selectOption('boiler');await page.getByRole('button',{name:'Apply template'}).click();
 await expect(page.getByRole('status').filter({hasText:'Guide attached'})).toContainText('Food truck shift close evidence');
 await page.getByRole('button',{name:'Open this job in Mobile Capture'}).click();await page.getByText('What to capture for this job',{exact:true}).click();
 const guide=page.getByTestId('snapproof-capture-guide');await expect(guide).toContainText('Stock and cleanup exceptions');await expect(guide).toContainText('native register close and inventory records');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('mobile organization manager revises reusable guide steps without silently rewriting attached evidence instructions',async({page})=>{
 await page.setViewportSize({width:390,height:844});await mount(page,'#edit-guide');
 await page.getByRole('button',{name:/Warehouse guide revision/}).click();
 await page.getByRole('button',{name:'Edit organization guide'}).click();
 await page.getByRole('button',{name:'Move step 2 up'}).click();
 await expect(page.getByLabel('Step 1 title')).toHaveValue('After');
 await page.getByLabel('Guide name').fill('Warehouse revised guide');
 await page.getByRole('button',{name:'Review reusable guide'}).click();
 await page.getByRole('button',{name:'Save reviewed guide revision'}).click();
 await expect(page.getByText('Current organization guide revision verified.',{exact:false})).toBeVisible();
 expect(await page.evaluate(()=>Number((window as any).guideEdits))).toBe(1);
 expect(await page.evaluate(()=>Number((window as any).applications||0))).toBe(0);
 await page.getByLabel('Job to update').selectOption('boiler');
 await page.getByRole('button',{name:'Review guide replacement'}).click();
 await expect(page.getByText(/previous revision/)).toBeVisible();
 await page.getByRole('button',{name:'Replace guide on this job'}).click();
 await expect(page.getByText(/Guide attached:/)).toBeVisible();
 expect(await page.evaluate(()=>Number((window as any).applications))).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('phone capture selects a real attached guide step and creates exact offline replay pin without claiming proof approval',async({page})=>{
 await page.setViewportSize({width:390,height:844});await mount(page,'#guided-capture');
 const guide=page.getByTestId('snapproof-capture-guide');await guide.locator('summary').click();
 const steps=guide.getByRole('region',{name:'Capture step evidence'});
 await expect(steps).toContainText('No linked file for this exact step');
 const coverage=page.getByRole('region',{name:'Exact guide capture coverage'});
 await expect(coverage.getByRole('progressbar')).toHaveAttribute('aria-valuenow','0');
 await coverage.getByRole('button',{name:'Capture next missing step: Before the install'}).click();
 await expect(page.getByRole('status').filter({hasText:'Selected capture step:'})).toContainText('Before the install');
 await expect(page.getByLabel('Camera, file, or voice note')).toBeFocused();
 await page.getByLabel('Camera, file, or voice note').setInputFiles({name:'baseline.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4 synthetic fixture')});
 const draft=page.getByRole('region',{name:'Review local capture draft'});
 await expect(draft).toContainText('baseline.pdf');await expect(draft).toContainText('Not uploaded, scanned, or independently approved yet');
 await expect(coverage.getByRole('button',{name:'Capture next missing step: Before the install'})).toBeDisabled();
 await page.getByRole('button',{name:'Secure capture'}).click();
 await expect.poll(()=>page.evaluate(()=>Boolean((window as any).guidedQueued))).toBe(true);
 const queued=await page.evaluate(()=>(window as any).guidedQueued);
 expect(queued.jobId).toBe('boiler');expect(queued.payload.guideStep).toMatchObject({templateId:'builtin-sp-install-1',templateVersion:1,stepKey:'before',stepDigest:expect.stringMatching(/^[a-f0-9]{64}$/)});
 await expect(steps).toContainText('No linked file for this exact step');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('phone manager reviews actual guided coverage, missing files are not completion, then explicitly closes field work without approving proof',async({page})=>{
 await page.setViewportSize({width:390,height:844});await mount(page,'#guide-closeout');
 const desk=page.getByRole('region',{name:'Reviewed guide closeout'});
 const read=desk.getByRole('button',{name:'Review current capture coverage'});await read.click();
 await expect(desk.getByText(/1 of 1 steps have no linked clean-scanned file/)).toBeVisible();
 await expect(desk.getByRole('button',{name:'Mark reviewed field work complete'})).toHaveCount(0);
 await expect(desk.getByRole('button',{name:'Open exact job in Mobile Capture'})).toBeVisible();
 await read.click();await expect(desk.getByText(/0 of 1 steps/)).toBeVisible();
 await expect(desk.getByRole('button',{name:'Mark reviewed field work complete'})).toBeDisabled();
 await desk.getByLabel(/I personally reviewed/).check();await desk.getByRole('button',{name:'Mark reviewed field work complete'}).click();
 await expect.poll(()=>page.evaluate(()=>Number((window as any).guideCompletions))).toBe(1);
 await expect(page.getByRole('button',{name:'Submit proof for review'})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('phone field manager records evidence-linked issue then reviews separate corrective file without changing proof approval',async({page})=>{
 await page.setViewportSize({width:390,height:844});await mount(page,'#finding-review');
 await page.getByLabel('Link clean-scanned captured evidence (optional)').selectOption('original-file');
 await page.getByLabel('Issue',{exact:true}).fill('Observed issue');await page.getByLabel('Cause',{exact:true}).fill('Loose fitting');
 await page.getByRole('button',{name:'Add finding'}).click();await expect(page.getByText('Original linked evidence: Before file')).toBeVisible();
 const review=page.getByLabel('Review actual finding resolution',{exact:true});await review.locator('summary').click();
 await review.getByLabel('Corrective evidence').selectOption('fix-file');await review.getByLabel('Actual reviewed correction').fill('Replaced and checked fitting');
 await expect(review.getByRole('button',{name:'Record reviewed finding resolution'})).toBeDisabled();await review.getByLabel(/I reviewed the actual correction/).check();
 await review.getByRole('button',{name:'Record reviewed finding resolution'}).click();
 await expect(page.getByText(/Corrective evidence recorded: Correction file/)).toBeVisible();await expect(page.getByText('Original linked evidence: Before file')).toBeVisible();
 expect(await page.evaluate(()=>[(window as any).findingWrites,(window as any).resolutionWrites])).toEqual([1,1]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
