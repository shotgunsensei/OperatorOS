import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const web = resolve(import.meta.dirname, '..');
const require = createRequire(resolve(web, 'package.json'));
const { build } = require('esbuild') as typeof import('esbuild');

test('permit closeout shows ordered blockers and opens the exact source at phone width', async ({ page }) => {
  const origin = 'http://127.0.0.1:41889';
  const tenant = 'synthetic-closeout-tenant';
  const project = 'synthetic-closeout-project';
  const api = '/api/modules/permit-warranty/projects/' + project + '/closeout-packets/readiness';
  const rows = [
    {id:'permit-one',kind:'permit',title:'Building permit',version:3,state:'blocked',code:'permit_pending',message:'Resolve the permit record.'},
    {id:'punch-two',kind:'field_punch',title:'Repair north bracket',version:2,state:'blocked',code:'punch_pending',message:'Accept the exact punch proof.'},
    {id:'turnover-three',kind:'closeout',title:'Recorded turnover',version:2,state:'ready',code:null,message:null},
    {id:'inspection-four',kind:'inspection',title:'Bracket inspection',version:2,state:'ready',code:null,message:null},
  ];
  let ready = false, referenceMissing = true;
  let readMode:'foreign'|'version'|'aggregate'|'authority'|'current'='foreign';
  const bundle = await build({
    stdin:{resolveDir:web,loader:'tsx',contents:`
      import { createRoot } from 'react-dom/client';
      import { ConstructionCloseoutReadiness } from './src/components/industry/ConstructionCloseoutReadiness';
      localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
      createRoot(document.getElementById('root')!).render(<ConstructionCloseoutReadiness
        tenantId={${JSON.stringify(tenant)}} projectId={${JSON.stringify(project)}} projectVersion={4} recordsRevision="v1" canWrite
        open={r => { document.getElementById('opened')!.textContent = JSON.stringify([r.kind,r.id,r.version]); }}/>);
    `},
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
    bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',
    outfile:'closeout-readiness-fixture.js',nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
  });
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({contentType:'text/html',body:
      '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><main id="root"></main><output id="opened"></output>'});
    if (url.pathname !== api) return route.abort();
    expect(req.method()).toBe('GET');
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    return route.fulfill({json:{
      projectId:readMode==='foreign'?'another-job':project,projectVersion:readMode==='version'?3:4,
      requirements:ready?rows.map(row=>({...row,state:'ready',code:null,message:null})):rows,
      counts:readMode==='aggregate'?{ready:3,blocked:0}:ready?{ready:4,blocked:0}:{ready:2,blocked:2},
      packetIssue:null,packetReady:ready,sourceSha256:ready?'a'.repeat(64):null,
      unreferencedPassingVisits:ready&&referenceMissing?[{id:'visit-four',title:'Recorded north bracket pass',
        version:4,inspectionId:'inspection-four'}]:[],
      externalAuthorityVerified:readMode==='authority',originalFilesIncluded:0,
    }});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const section = page.getByRole('region',{name:'Internal closeout readiness'});
  await expect(section.getByRole('alert')).toContainText('Could not verify readiness for this exact job revision',{timeout:3500});
  await expect(section.getByRole('button',{name:'Open Building permit'})).toHaveCount(0);
  for(const fault of ['version','aggregate','authority'] as const){
    readMode=fault;
    await section.getByRole('button',{name:'Refresh closeout readiness'}).click();
    await expect(section.getByRole('alert')).toContainText('Could not verify readiness for this exact job revision',{timeout:3500});
    await expect(section.getByRole('button',{name:'Open Building permit'})).toHaveCount(0);
  }
  readMode='current';
  await section.getByRole('button',{name:'Refresh closeout readiness'}).click();
  await expect(section).toContainText('2 blocked · 2 ready');
  const blockers = section.getByRole('listitem');
  await expect(blockers).toHaveCount(2);
  await expect(blockers.nth(0)).toContainText('Building permit · Permit record · v3');
  await expect(blockers.nth(0)).toContainText('Resolve the permit record.');
  await expect(blockers.nth(1)).toContainText('Repair north bracket · Punch item · v2');
  await expect(blockers.nth(1)).toContainText('Accept the exact punch proof.');
  await blockers.nth(1).getByRole('button',{name:'Open Repair north bracket'}).click();
  await expect(page.locator('#opened')).toHaveText('["field_punch","punch-two",2]');
  const filter=section.getByRole('combobox',{name:'Filter closeout blockers'});
  await filter.selectOption('field_punch');
  await expect(section).toContainText('Showing 1 of 2 blockers');
  await expect(section.getByRole('button',{name:'Open Building permit'})).toHaveCount(0);
  await expect(section.getByRole('button',{name:'Open Repair north bracket'})).toBeVisible();
  const lookup=section.getByRole('searchbox',{name:'Find closeout requirements'});
  await lookup.fill('brácket');
  await expect(section.getByRole('status')).toContainText('1 blocked and 1 ready shown.');
  await expect(section.getByRole('button',{name:'Open Repair north bracket'})).toBeVisible();
  await lookup.fill('building');
  await expect(section.getByRole('status')).toContainText('0 blocked and 0 ready shown.');
  await expect(section.getByRole('button',{name:'Open Building permit'})).toHaveCount(0);
  await section.getByRole('button',{name:'Clear requirement search'}).click();
  await expect(lookup).toBeFocused();
  await expect(filter).toHaveValue('field_punch');
  await lookup.fill('brácket');
  await section.getByRole('button',{name:'Refresh closeout readiness'}).click();
  await expect(filter).toHaveValue('field_punch');
  await expect(lookup).toHaveValue('brácket');
  await expect(section).toContainText('2 blocked · 2 ready');
  const handoff=section.getByRole('button',{name:'Download field blocker handoff'});
  await expect(handoff).toBeVisible({timeout:1500});
  let downloaded=0;
  page.on('download',()=>downloaded++);
  const [file]=await Promise.all([page.waitForEvent('download'),handoff.click()]);
  expect(file.suggestedFilename()).toBe('internal-closeout-blockers.txt');
  const content=await readFile((await file.path())!,'utf8');
  expect(content).toContain('2 blocked · 2 ready');
  expect(content).toContain('Permit record: 1');
  expect(content).toContain('Punch item: 1');
  expect(content).toContain('Project record v4');
  expect(content).toContain('No sign-off or authority approval');
  expect(content).not.toMatch(/permit-one|punch-two|north bracket|synthetic-closeout|Resolve the permit/i);
  ready=true;
  await handoff.click();
  await expect(section.getByRole('alert')).toContainText('No file was downloaded.');
  expect(downloaded).toBe(1);
  await expect(handoff).toHaveCount(0);
  ready=false;
  await section.getByRole('button',{name:'Refresh closeout readiness'}).click();
  await section.getByRole('button',{name:'Clear requirement search'}).click();
  await section.getByText('Ready internal requirements').click();
  await expect(section.getByText('Recorded turnover',{exact:true})).toBeVisible();
  ready = true;
  await section.getByRole('button',{name:'Refresh closeout readiness'}).click();
  await expect(section).toContainText('0 blocked · 4 ready');
  await expect(section).toContainText('No sign-off or external approval was added');
  await expect(section.getByText('Accept the exact punch proof.')).toHaveCount(0);
  const advisory=section.getByRole('complementary',{name:'Recorded passes without authority references'});
  await expect(advisory).toContainText('Recorded north bracket pass · v4');
  await expect(advisory).toContainText('Do not record a second visit unless one actually occurred.');
  referenceMissing = false;
  await section.getByRole('button',{name:'Refresh closeout readiness'}).click();
  await expect(advisory).toHaveCount(0);
  await expect(section).toContainText('0 blocked · 4 ready');
});
