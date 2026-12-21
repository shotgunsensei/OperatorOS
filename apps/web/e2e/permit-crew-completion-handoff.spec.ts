import { expect,test } from '@playwright/test';
import { build } from 'esbuild';
import { dirname,resolve } from 'node:path';
import { createRequire } from 'node:module';

for(const scenario of ['lost-offer','mismatched-review','refused-offer','refused-non-json-offer'] as const)test('390px exact field-work handoff '+scenario,async({page})=>{
  const manager=scenario==='mismatched-review',refused=scenario.startsWith('refused-');
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42087';
  const require=createRequire(resolve(web,'package.json'));
  const path='/api/modules/permit-warranty/projects/synthetic-job/crew-dispatch/exact-appointment/completion-handoff';
  const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';
    import {ConstructionCrewCompletionHandoff} from './src/components/industry/ConstructionCrewCompletionHandoff';
    localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(
      <ConstructionCrewCompletionHandoff tenantId="lab-org" path="${path}" appointmentId="exact-appointment" appointmentVersion={2} milestoneVersion={3} disabled={false}/>);`,
    loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'crew-handoff-browser.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  type Receipt={id:string;sha256:string;status:string;appointmentVersion:number;milestoneVersion:number;recordedAt:string};
  const source={id:'fixture-offer',sha256:'a'.repeat(64),status:'submitted',appointmentVersion:2,milestoneVersion:3,
    recordedAt:'2026-12-14T09:02:00Z',reference:'FIELD-ALCOVE-01',workOn:'2026-12-14'};
  let current:Receipt|undefined;
  const attempts:Record<string,unknown>[]=[];
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width"><main></main>'});
    if(url.pathname!==path)return route.abort();
    expect(req.headers()['x-tenant-id']).toBe('lab-org');
    if(req.method()==='GET')return route.fulfill({json:{appointmentId:'exact-appointment',appointmentVersion:2,milestoneVersion:3,
      current:true,canOffer:!manager&&!current,canReview:manager&&!current,
      history:current?[current]:[],offer:manager||current?source:null,review:manager?current??null:null}});
    expect(req.method()).toBe('POST');
    const body=req.postDataJSON();attempts.push(body);
    expect(body).toMatchObject({expectedVersion:2,expectedMilestoneVersion:3,...(manager?
      {action:'review',offerId:source.id,offerSha256:source.sha256,decision:'ready_for_manager_completion'}:
      {action:'offer',workOn:'2026-12-14',reference:'FIELD-ALCOVE-01',previousReceiptId:null})});
    if(refused&&attempts.length===1)return scenario==='refused-non-json-offer'?
      route.fulfill({status:409,contentType:'text/html',body:'<p>Conflict</p>'}):
      route.fulfill({status:409,json:{error:'The handoff must be refreshed.'}});
    current??={...source,id:'saved-exact-receipt',status:manager?'ready':'submitted'};
    if(scenario==='lost-offer'&&attempts.length===1)return route.abort('connectionreset');
    return route.fulfill({status:attempts.length===1?201:200,json:{appointmentId:'exact-appointment',requestId:manager&&attempts.length===1?'different-command':body.requestId,
      receipt:current,replayed:attempts.length>1}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  await page.getByText('Field-work completion handoff',{exact:true}).click();
  const card=page.getByRole('region',{name:'Field-work completion handoff'});
  await card.getByRole('button',{name:'Load this handoff'}).click();
  if(manager){
    await expect(card.getByText('Reviewed source: FIELD-ALCOVE-01 · work date 2026-12-14 (UTC)')).toBeVisible();
    await card.getByLabel('Internal disposition').selectOption('ready_for_manager_completion');
    await card.getByRole('checkbox',{name:'I independently reviewed this exact reference.'}).check();
    await card.getByRole('button',{name:'Record internal review'}).click();
    await expect(card.getByRole('alert')).toContainText('receipt could not be verified');
    await expect(card.getByRole('status')).toHaveCount(0);
    await card.getByRole('button',{name:'Retry original handoff'}).click();
    await expect(card.getByRole('status')).toHaveText('Internal review recorded. Complete the milestone separately.');
    expect(attempts).toHaveLength(2);expect(attempts[0]).toEqual(attempts[1]);
  }else if(refused){
    await card.getByLabel('Actual work date (UTC)').fill('2026-12-14');
    await card.getByLabel('Internal evidence reference').fill('FIELD-ALCOVE-01');
    await card.getByRole('checkbox',{name:'I performed this work and checked its reference.'}).check();
    await card.getByRole('button',{name:'Send for internal review'}).click();
    await expect(card.getByRole('alert')).toHaveText('The handoff must be refreshed.');
    await expect(card.getByRole('button',{name:'Retry original handoff'})).toHaveCount(0);
    await expect(card.getByRole('button',{name:'Send for internal review'})).toHaveCount(0);
    await card.getByRole('button',{name:'Load this handoff'}).click();
    await expect(card.getByLabel('Actual work date (UTC)')).toHaveValue('2026-12-14');
    await expect(card.getByLabel('Internal evidence reference')).toHaveValue('FIELD-ALCOVE-01');
    const checked=card.getByRole('checkbox',{name:'I performed this work and checked its reference.'});
    await expect(checked).not.toBeChecked();
    expect(attempts).toHaveLength(1);
    await checked.check();
    await card.getByRole('button',{name:'Send for internal review'}).click();
    await expect(card.getByRole('status')).toHaveText('Field work handed off for independent review. The milestone is still in progress.');
    expect(attempts).toHaveLength(2);expect(attempts[0].requestId).not.toEqual(attempts[1].requestId);
  }else{
    await card.getByLabel('Actual work date (UTC)').fill('2026-12-14');
    await card.getByLabel('Internal evidence reference').fill('FIELD-ALCOVE-01');
    await card.getByRole('checkbox',{name:'I performed this work and checked its reference.'}).check();
    await card.getByRole('button',{name:'Send for internal review'}).click();
    await expect(card.getByRole('button',{name:'Retry original handoff'})).toBeVisible();
    await expect(card.getByRole('button',{name:'Send for internal review'})).toHaveCount(0);
    await card.getByRole('button',{name:'Retry original handoff'}).click();
    await expect(card.getByRole('status')).toHaveText('Field work handed off for independent review. The milestone is still in progress.');
    expect(attempts).toHaveLength(2);expect(attempts[0]).toEqual(attempts[1]);
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
