import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px personal field day prioritizes current native tasks and preserves exact job handoff',async({page})=>{
 const tenant='synthetic-tenant',origin='https://field-day.invalid',base='/api/modules/permit-warranty';
 const crew={id:'visit-a',projectId:'job-a',projectTitle:'East site',milestoneId:'milestone-a',milestoneTitle:'Crew start',version:1,status:'scheduled',startsAt:'2027-01-01T09:00:00Z',canAcknowledge:true};
 const punch={id:'punch-a',projectId:'job-b',jobTitle:'West site',title:'Door seal',version:2,status:'rework',canSubmit:true};
 const otherPunch={...punch,id:'punch-other',title:'Other worker hidden',canSubmit:false,canReview:true};
 const blockedPunch={...punch,id:'punch-blocked',title:'My waiting repair',ownAssignment:true,canSubmit:false,openBlockerId:'native-blocker'};
 const foreignBlocked={...blockedPunch,id:'other-blocked',title:'Other blocked repair hidden',ownAssignment:false};
 const warranty={visitId:'visit-warranty',visitVersion:1,projectId:'job-w',projectTitle:'Warranty site',claimId:'claim-w',claimTitle:'Warranty fitting',claimVersion:1,claimStatus:'scheduled',status:'assigned',
   startsAt:'2027-01-01T09:30:00Z',endsAt:'2027-01-01T10:30:00Z',workNote:'Use the actual fitting.',canArrive:true};
 const warrantyPath=base+'/projects/job-w/warranty/claim-w/service-dispatch';
 let nativeVisit={id:warranty.visitId,status:'assigned',version:1,data:{projectId:warranty.projectId,claimId:warranty.claimId,assigneeId:'worker-a',startsAt:warranty.startsAt,endsAt:warranty.endsAt,workNote:warranty.workNote},canArrive:true,canSubmit:false,canAccept:false};
 const order={id:'scope-a',projectId:'job-c',projectTitle:'South site',title:'Roof direction',version:1,status:'issued',canRespond:true,due:'2027-01-03'};
 let failCorrection=true,writes=0;
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionFieldDay} from './src/components/industry/ConstructionFieldDay';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionFieldDay tenantId="${tenant}" canWrite={true} open={task=>{document.getElementById('handoff')!.textContent=task.kind+':'+task.projectId+':'+task.targetId;}}/>);`},write:false,bundle:true,outfile:'field-day.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',async route=>{
   const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><div id="handoff"></div>'});
   expect(r.headers()['x-tenant-id']).toBe(tenant);if(r.method()!=='GET')writes++;
   const headers={'cache-control':'private, no-store'};
   if(u.pathname===base+'/my-crew-work')return route.fulfill({headers,json:{assignments:[crew],truncated:false}});
   if(u.pathname===base+'/punch-agenda')return route.fulfill({headers,json:{rows:[punch,otherPunch,blockedPunch,foreignBlocked],truncated:false}});
   if(u.pathname===base+'/my-correction-work')return failCorrection?route.fulfill({status:503,headers,json:{error:'Unavailable'}}):route.fulfill({headers,json:{work:[{id:'repair-a',projectId:'job-d',projectTitle:'North site',findings:'Repair bracket',version:1,status:'assigned',due:'2027-01-02',proof:[]}],truncated:false,unverified:0}});
   if(u.pathname===base+'/my-warranty-service')return route.fulfill({headers,json:{work:[warranty],truncated:false,unverified:0}});
   if(u.pathname===warrantyPath)return route.fulfill({headers,json:{visits:[nativeVisit,{...nativeVisit,id:'other-visit',status:'proof_submitted',canAccept:true}]}});
   if(u.pathname===warrantyPath+'/'+warranty.visitId&&r.method()==='PATCH'){
    expect(r.postDataJSON()).toEqual({action:'arrive',expectedVersion:1});
    nativeVisit={...nativeVisit,version:2,status:'arrived',canArrive:false,canSubmit:true,data:{...nativeVisit.data,arrivedBy:'worker-a',arrivedAt:'2027-01-01T09:31:00Z'} as typeof nativeVisit.data};
    return route.fulfill({headers,json:{visit:nativeVisit}});
   }
   if(u.pathname===base+'/my-subcontractor-work')return route.fulfill({headers,json:{work:[order],truncated:false,unverified:0}});
   return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Load my field day'}).click();await expect(page.getByRole('alert')).toContainText('field day is incomplete');await expect(page.getByText('Other worker hidden')).toHaveCount(0);
 await page.getByRole('button',{name:'Acknowledge scheduled visit: Crew start'}).click();await expect(page.locator('#handoff')).toHaveText('crew:job-a:milestone-a');
 await page.getByRole('button',{name:'Record corrected after-work proof: Door seal'}).click();await expect(page.locator('#handoff')).toHaveText('punch:job-b:punch-a');
 await page.getByRole('button',{name:'Respond to the exact scope edition: Roof direction'}).click();await expect(page.locator('#handoff')).toHaveText('scope:job-c:scope-a');
 failCorrection=false;await page.getByRole('button',{name:'Load my field day'}).click();await page.getByRole('button',{name:'Record fresh repair evidence: Repair bracket'}).click();await expect(page.locator('#handoff')).toHaveText('correction:job-d:repair-a');
 await expect(page.getByRole('alert')).toHaveCount(0);expect(writes).toBe(0);
 await expect(page.getByText('Other blocked repair hidden')).toHaveCount(0);
 await page.getByRole('button',{name:'Check my reported work blocker: My waiting repair'}).click();await expect(page.locator('#handoff')).toHaveText('punch:job-b:punch-blocked');
 await page.getByRole('button',{name:'Record actual arrival or handback: Warranty fitting'}).click();
 await expect(page.getByRole('button',{name:'Load my field day'})).toBeDisabled();
 await page.getByRole('button',{name:'Record my arrival now'}).click();
 await expect(page.getByText('Server-stamped arrival recorded.')).toBeVisible();
 await expect(page.getByRole('button',{name:'Submit repair proof'})).toBeVisible();
 await expect(page.getByText('Record service acceptance',{exact:true})).toHaveCount(0);
 expect(writes).toBe(1);
 await page.getByRole('button',{name:'Close exact warranty visit'}).click();
 await page.getByRole('button',{name:'Open original warranty callback: Warranty fitting'}).click();
 await expect(page.locator('#handoff')).toHaveText('warranty:job-w:claim-w');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
