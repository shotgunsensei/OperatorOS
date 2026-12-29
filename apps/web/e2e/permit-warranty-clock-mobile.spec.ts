import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager activates typed asset clock only from matching written dates and accepted handoff',async({page})=>{
 const tenant='synthetic-tenant',origin='https://warranty-clock.invalid',path='/api/modules/permit-warranty/projects/job/warranty-clock';
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionWarrantyClock} from './src/components/industry/ConstructionWarrantyClock';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionWarrantyClock tenantId="${tenant}" projectId="job" canWrite/>);`},write:false,bundle:true,outfile:'clock-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const term={id:'term',version:1,title:'HVAC workmanship',provider:'Vendor',reference:'WRITTEN-01',terms:'Written terms and exclusions',startsOn:'2026-12-27',endsOn:'2027-12-26'};
 const second={...term,id:'term2',title:'Electrical workmanship',reference:'WRITTEN-02'},third={...term,id:'term3',title:'Plumbing workmanship',reference:'WRITTEN-03'};
 const asset={id:'asset',edition:2,assetTag:'AHU-1',equipment:'Air handler',reference:'WRITTEN-01',startsOn:term.startsOn,endsOn:term.endsOn,sourceId:'packet',sourceSha256:'a'.repeat(64),editionSha256:'b'.repeat(64)};
 const packet={id:'packet',digest:'a'.repeat(64),serial:2,attestedAt:'2026-12-26T12:00:00Z'};
 const handoff={id:'handoff',digest:packet.digest,version:2,reviewedAt:'2026-12-27T12:00:00Z'};
 const event={id:'handoff',kind:'handoff',title:'Independent internal turnover review',date:'2026-12-27',version:2,reference:packet.digest};
 const install={id:'install',kind:'installation',title:'Recorded prior installation',date:'2026-12-25',version:3,reference:'INSTALL-REF'};
 let review:Record<string,unknown>|undefined,receipt:Record<string,unknown>|undefined,writes=0,reads=0,groupWrites=0;
 const reviewed=new Map<string,Record<string,unknown>>(),groupReceipts:Record<string,unknown>[]=[];
 await page.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});expect(r.headers()['x-tenant-id']).toBe(tenant);
 if(u.pathname===path+'/review'){const c=r.postDataJSON();expect(c.eventId).toBe(handoff.id);
  const selected=[term,second,third].find(t=>t.id===c.termId)!;
  if(c.targetKind==='asset')expect(c.assetEditionId).toBe(asset.id);
  review={projectId:'job',target:c.targetKind==='asset'?{kind:'asset',key:'asset:AHU-1',label:'AHU-1 Air handler',asset}:{kind:'trade',key:'trade:'+selected.id,label:selected.title,asset:null},term:selected,source:{packet,handoff},event,startsOn:selected.startsOn,endsOn:selected.endsOn,previousId:null,previousSha256:null,note:c.note,statement:'Internal recorded warranty clock only. No coverage decision.',sha256:(selected.id==='term'?'c':selected.id==='term2'?'e':'f').repeat(64)};
  reviewed.set(selected.id,review);return route.fulfill({json:{review}});
 }
 if(u.pathname===path+'/batch'){groupWrites++;const c=r.postDataJSON();expect(c.items).toHaveLength(2);
  for(const command of c.items){const exact=reviewed.get(command.choice.termId)!;expect(command.expectedSha256).toBe(exact.sha256);groupReceipts.push({id:'activation-'+command.choice.termId,requestId:command.requestId,recordedAt:'2026-12-28T12:00:00Z',receiptSha256:'d'.repeat(64),review:exact});}
  return route.fulfill({status:503,json:{error:'Response lost'}});
 }
 expect(u.pathname).toBe(path);if(r.method()==='POST'){writes++;const c=r.postDataJSON();expect(c.expectedSha256).toBe('c'.repeat(64));receipt={id:'activation',requestId:c.requestId,recordedAt:'2026-12-28T12:00:00Z',receiptSha256:'d'.repeat(64),review};return route.fulfill({status:503,json:{error:'Response lost'}});}
 reads++;return route.fulfill({json:{terms:[term,second,third],assets:[asset],source:{packet,handoff,events:[event,install]},sourceStatus:'Current independent internal handoff verified.',activations:[...groupReceipts,...(receipt?[receipt]:[])]}});
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});await page.getByRole('button',{name:'Activate a typed warranty coverage clock'}).click();
 await page.getByLabel('Coverage target').selectOption('asset');await page.getByLabel('Written coverage term').selectOption('term');await page.getByLabel('Matching equipment edition').selectOption('asset');
 await page.getByLabel('Documented clock-start event').selectOption('install');await page.getByRole('textbox',{name:/Evidence linking/}).fill('Verified written asset terms and actual event');await expect(page.getByText(/does not match the actual recorded event/)).toBeVisible();await expect(page.getByRole('button',{name:'Review exact warranty clock'})).toBeDisabled();
 await page.getByLabel('Documented clock-start event').selectOption('handoff');await page.getByRole('button',{name:'Review exact warranty clock'}).click();await expect(page.getByRole('region',{name:'Exact reviewed coverage clock'})).toContainText('Written expiry: 2027-12-26');
 await expect(page.getByRole('button',{name:'Activate reviewed warranty clock'})).toBeDisabled();await page.getByLabel(/I verified the actual event/).check();await page.getByRole('button',{name:'Activate reviewed warranty clock'}).click();
 await expect(page.getByText(/Exact historical activation retained/)).toBeVisible();expect(writes).toBe(1);expect(reads).toBe(2);await page.getByText('Recorded coverage clock history (1)').click();await expect(page.getByText(/Latest recorded activation/)).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.getByLabel('Coverage target').selectOption('trade');
 for(const id of ['term2','term3']){
  await page.getByLabel('Written coverage term').selectOption(id);
  await page.getByRole('textbox',{name:/Evidence linking/}).fill('Verified exact written trade and actual recorded event');
  await page.getByRole('button',{name:'Review exact warranty clock'}).click();
  await page.getByLabel(/I verified the actual event/).check();
  await page.getByRole('button',{name:'Add exact clock to activation group'}).click();
 }
 await page.getByLabel(/I confirm every exact written term/).check();
 await page.getByRole('button',{name:'Activate reviewed warranty group'}).click();
 await expect(page.getByText(/Recorded 2 exact internal coverage clocks/)).toBeVisible();expect(groupWrites).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
