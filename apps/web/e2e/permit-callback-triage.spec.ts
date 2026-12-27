import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px manager takes, completes and independently returns exact callback triage without dispatch',async({page})=>{
  const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionCallbackTriage} from './src/components/industry/ConstructionCallbackTriage';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionCallbackTriage tenantId="lab-org" projectId="job-a" claimId="claim-a" claimVersion={2} canWrite/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'triage.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  const origin='http://127.0.0.1:42682',url='/api/modules/permit-warranty/projects/job-a/warranty/claim-a/triage';
  type Entry={id:string;action:'take'|'complete'|'return';claimVersion:number;previousId:string|null;reason:string;priority?:string;nextStep?:string;recordedAt:string;recordedByMe:boolean};
  let history:Entry[]=[],independent=false,stale=false,posts=0;
  await page.route('**/*',async r=>{
    const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();
    if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});
    if(u.pathname!==url)return r.abort();
    expect(r.request().headers()['x-tenant-id']).toBe('lab-org');
    const current=history.at(-1);
    if(r.request().method()==='POST'){
      const body=r.request().postDataJSON();expect(body).toMatchObject({expectedClaimVersion:2,previousId:current?.id??null,requestId:expect.any(String)});
      const action=body.action;expect(action).toBe(!current||current.action==='return'?'take':independent?'return':'complete');
      if(action==='take')expect(body).toMatchObject({priority:'prompt',nextStep:'review_documents'});
      const entry:Entry={id:'receipt-'+(++posts),action,claimVersion:2,previousId:body.previousId,reason:body.reason,
        ...(action==='take'?{priority:body.priority,nextStep:body.nextStep}:{}),recordedAt:'2026-12-28T10:00:00Z',recordedByMe:true};
      history.push(entry);return r.fulfill({status:201,json:{receipt:entry,replayed:false}});
    }
    const visible=history.map(e=>({...e,recordedByMe:!independent||e.action==='return'}));
    return r.fulfill({json:{claimId:'claim-a',claimVersion:stale?3:2,coverage:'undecided',dispatchRecorded:false,
      state:!current?'untriaged':current.action==='take'?'in_review':current.action==='complete'?'triaged':'returned',
      current:visible.at(-1)??null,history:visible,canTake:!current||current.action==='return',
      canComplete:current?.action==='take'&&!independent,canReturn:!!current&&current.action!=='return'&&independent}});
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByRole('button',{name:'Open internal triage'}).click();
  await page.getByLabel('Review priority').selectOption('prompt');await page.getByLabel('Next internal action').selectOption('review_documents');
  await page.getByLabel('Reason and next action').fill('Review written scope before scheduling.');
  await page.getByRole('button',{name:'Take responsibility for triage'}).click();
  await expect(page.getByText('Triage in progress',{exact:true})).toBeVisible();expect(posts).toBe(1);
  await page.getByLabel('Internal triage finding').fill('Reviewed documents and recorded the next internal step.');
  await page.getByRole('button',{name:'Record internal triage completed'}).click();
  await expect(page.getByText('Internal triage finished',{exact:true})).toBeVisible();expect(posts).toBe(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  independent=true;await page.getByRole('button',{name:'Reload exact callback triage'}).click();
  await page.getByLabel('Reason for independent return').fill('Need additional written information.');
  await page.getByRole('button',{name:'Return for fresh triage'}).click();await expect(page.getByText('Returned to triage queue',{exact:true})).toBeVisible();expect(posts).toBe(3);
  await page.getByText('Immutable triage history (3)').click();await expect(page.getByText('Reviewed documents and recorded the next internal step.',{exact:false})).toBeVisible();
  await page.setViewportSize({width:1280,height:900});stale=true;await page.getByRole('button',{name:'Reload exact callback triage'}).click();
  await expect(page.getByRole('alert')).toContainText('callback version');await expect(page.getByRole('button',{name:'Take responsibility for triage'})).toHaveCount(0);expect(posts).toBe(3);
});
