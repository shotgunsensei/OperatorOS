import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager records a deficiency and links the corrected actual filing',async({page})=>{
  const origin='https://permit-deficiency.invalid',tenant='synthetic-operator',api='/api/modules/permit-warranty/projects/job-a/permits/permit-a/submission-packets';
  const bundle=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {ConstructionSubmissionPacket} from './src/components/industry/ConstructionSubmissionPacket';
    localStorage.setItem('activeTenantId','${tenant}');
    createRoot(document.querySelector('main')!).render(<ConstructionSubmissionPacket tenantId="${tenant}" projectId="job-a" permitId="permit-a" canWrite/>);
  `},bundle:true,write:false,outfile:'permit-deficiency.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const day='2026-12-14';
  const docs=[{label:'Site diagram',reference:'OLD-REF'}];
  const packet={id:'packet-old',serial:1,digest:'a'.repeat(64),recordedAt:day+'T01:00:00Z',manifest:{requirements:docs},
    receipt:{id:'receipt-old',externalReference:'SYNTHETIC-OLD',submittedOn:day,method:'authority_portal'}};
  const newer={...packet,id:'packet-new',serial:2,digest:'b'.repeat(64),manifest:{requirements:[{label:'Site diagram',reference:'NEW-REF'}]},
    receipt:{...packet.receipt,id:'receipt-new'}};
  const finding={id:'finding-a',requirementIndex:0,requirementLabel:'Site diagram',reportedOn:day,deficiency:'missing',
    reference:'MISSING-DIAGRAM',response:null};
  const answer={id:'answer-a',findingId:finding.id,successorSerial:2,submittedOn:day};
  const binding={responseId:answer.id,successorDigest:newer.digest,successorReceiptId:newer.receipt.id};
  const verification={id:'review-1',verifiedAt:day+'T04:00:00Z'};
  let writes=0,verifications=0,eligible=false,stale=false;
  await page.route('**/*',async(route)=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});
    expect(request.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===api)return route.fulfill({json:{review:{requirements:docs,draftVersion:1,missing:[],authority:'Synthetic authority'},
      packets:[newer,{...packet,deficiencies:writes?[{...finding,response:writes===2?answer:null,
        ...(writes===2&&eligible&&!verifications?{reviewBinding:stale?{...binding,successorReceiptId:'mismatched'}:binding}:{}),
        ...(verifications?{verification}:{})}]:[]}],nextBefore:null}});
    if(url.pathname===api+'/packet-old/deficiencies'&&request.method()==='POST'){
      const command=request.postDataJSON();
      if(!writes)expect(command).toMatchObject({action:'report',digest:packet.digest,receiptId:packet.receipt.id,
        requirementIndex:0,reportedOn:day,deficiency:'missing',reference:'MISSING-DIAGRAM'});
      else expect(command).toMatchObject({action:'record_response',digest:packet.digest,receiptId:packet.receipt.id,
        findingId:finding.id,successorId:newer.id,successorDigest:newer.digest,successorReceiptId:newer.receipt.id});
      writes++;return route.fulfill({json:{record:writes===1?finding:answer}});
    }
    if(url.pathname===api+'/packet-old/deficiencies/finding-a/verify-response'&&request.method()==='POST'){
      expect(request.postDataJSON()).toEqual({...binding,requestId:expect.any(String),digest:packet.digest,receiptId:packet.receipt.id});
      verifications++;return route.fulfill({status:201,json:{receipt:verification}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByRole('button',{name:'Version 1 · Receipt recorded'}).click();
  const desk=page.getByRole('region',{name:'Recorded packet deficiencies'});
  await desk.getByText('Record reported deficiency',{exact:true}).click();
  await desk.getByLabel('Exact filed requirement').selectOption('0');
  await desk.getByLabel('Date reported (UTC)').fill(day);
  await desk.getByLabel('Reported deficiency reference').fill('MISSING-DIAGRAM');
  await desk.getByRole('button',{name:'Record exact filed deficiency'}).click();
  await expect(desk.getByText('Site diagram · Reported missing')).toBeVisible();
  await desk.getByLabel('Newer submitted packet').selectOption('packet-new');
  await desk.getByRole('button',{name:'Record corrected submission evidence'}).click();
  await expect(desk.getByText('Response documented: version 2',{exact:false})).toBeVisible();
  await expect(page.getByText('Recorded response evidence. No authority decision was recorded.')).toBeVisible();
  const verify=desk.getByRole('button',{name:'Verify filed response evidence'});
  await expect(verify).toHaveCount(0);
  eligible=true;
  await page.getByRole('button',{name:'Reload packet desk'}).click();
  await expect(verify).toBeVisible();
  stale=true;
  await verify.click();
  await expect(page.getByRole('alert')).toContainText('selected response evidence changed');
  await expect(verify).toHaveCount(0);
  expect(verifications).toBe(0);
  stale=false;
  await page.getByRole('button',{name:'Reload packet desk'}).click();
  await verify.click();
  await expect(desk.getByText('Verified internally · '+day+' UTC. No authority acceptance recorded.')).toBeVisible();
  await expect(page.getByText('Actual submission recorded: '+day+' · SYNTHETIC-OLD')).toBeVisible();
  await expect(verify).toHaveCount(0);
  expect(verifications).toBe(1);
  expect(writes).toBe(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
