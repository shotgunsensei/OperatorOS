import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {dirname,resolve} from 'node:path';
import {createRequire} from 'node:module';

for(const lost of [false,true])test('PW-03 reviewed native milestone completion '+(lost?'recovers the exact lost result on a phone':'deliberately completes on desktop'),async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42639',tenant='fixture-permit-complete';
 const require=createRequire(resolve(web,'package.json'));
 const path='/api/modules/permit-warranty/projects/synthetic-job/crew-dispatch/exact-appointment/completion-handoff';
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';
  import {ConstructionCrewCompletionHandoff} from './src/components/industry/ConstructionCrewCompletionHandoff';
  localStorage.setItem('activeTenantId','${tenant}');
  createRoot(document.querySelector('main')).render(<ConstructionCrewCompletionHandoff tenantId="${tenant}" path="${path}"
   appointmentId="exact-appointment" appointmentVersion={2} milestoneVersion={3} milestoneId="exact-milestone" disabled={false}
   onCompleted={()=>document.querySelector('output').textContent='Native records refreshed'}/>);`,loader:'tsx',resolveDir:web},
  bundle:true,write:false,outfile:'reviewed-native-completion.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const offer={id:'fixture-offer',sha256:'a'.repeat(64),status:'submitted',appointmentVersion:2,milestoneVersion:3,
   recordedAt:'2026-12-14T09:00:00.000Z',reference:'FIELD-ALCOVE-02',workOn:'2026-12-14'};
 const review={id:'fixture-review',sha256:'b'.repeat(64),status:'ready',appointmentVersion:2,milestoneVersion:3,recordedAt:'2026-12-14T10:00:00.000Z'};
 const note='Observed anchored assembly and checked recorded work reference.';
 let saved:Record<string,unknown>|undefined,reads=0;
 const writes:Record<string,unknown>[]=[];
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width"><main></main><output></output>'});
  expect(req.headers()['x-tenant-id']).toBe(tenant);
  if(req.method()==='GET'&&url.pathname===path){reads++;return route.fulfill({json:{appointmentId:'exact-appointment',appointmentVersion:2,
    milestoneVersion:saved?4:3,current:!saved,canOffer:false,canReview:false,canComplete:!saved,history:[offer,review],
    offer:saved?null:offer,review:saved?null:review,completion:saved??null}});}
  if(req.method()==='POST'&&url.pathname===path+'/complete'){
   const body=req.postDataJSON();writes.push(body);
   expect(body).toMatchObject({requestId:expect.any(String),expectedVersion:2,expectedMilestoneVersion:3,
    offerId:offer.id,offerSha256:offer.sha256,reviewId:review.id,reviewSha256:review.sha256,workOn:offer.workOn,reference:offer.reference,note});
   saved={id:'exact-result',sha256:'c'.repeat(64),requestId:body.requestId,appointmentId:'exact-appointment',appointmentVersion:2,
    previousMilestoneVersion:3,offerId:offer.id,offerSha256:offer.sha256,reviewId:review.id,reviewSha256:review.sha256,
    milestone:{id:'exact-milestone',version:4,status:'complete',completed:offer.workOn,proofRef:offer.reference,completionNote:note}};
   if(lost)return route.abort('connectionreset');
   return route.fulfill({status:201,json:{completion:saved,replayed:false}});
  }
  return route.abort();
 });
 await page.setViewportSize(lost?{width:390,height:844}:{width:1366,height:900});
 await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('Field-work completion handoff',{exact:true}).click();
 const card=page.getByRole('region',{name:'Field-work completion handoff'});
 await card.getByRole('button',{name:'Load this handoff'}).click();
 await expect(card).toContainText('FIELD-ALCOVE-02');
 const form=card.getByRole('form',{name:'Complete reviewed native milestone'});
 await form.getByLabel('Manager observation and work performed').fill(note);
 const button=form.getByRole('button',{name:'Complete this reviewed milestone'});
 await button.click();expect(writes).toEqual([]);
 await form.getByRole('checkbox').check();await button.click();
 await expect(card.getByRole('status')).toContainText('Native milestone completed');
 await expect(card).toContainText('Recorded native milestone completion');
 await expect(card).toContainText(note);
 await expect(page.locator('output')).toHaveText('Native records refreshed');
 expect(writes).toHaveLength(1);expect(reads).toBe(lost?2:1);
 await expect(button).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
