import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px personal field day prioritizes current native tasks and preserves exact job handoff',async({page})=>{
 const tenant='synthetic-tenant',origin='https://field-day.invalid',base='/api/modules/permit-warranty';
 let crew={id:'visit-a',projectId:'job-a',projectTitle:'East site',milestoneId:'milestone-a',milestoneTitle:'Crew start',version:1,milestoneVersion:1,milestoneStatus:'scheduled',status:'scheduled',startsAt:'2027-01-01T09:00:00Z',endsAt:'2027-01-01T10:00:00Z',canAcknowledge:true,canReportBlocker:false,canOpenHandoff:false,fieldBlockCode:null as string|null,fieldBlockReason:null as string|null,crew:'Crew A',workArea:'East entry',assignmentNote:'Inspect actual access',dependencyBlocked:false};
 const crewVisitPath=base+'/projects/job-a/crew-dispatch/visit-a';
 const crewHandoff={...crew,id:'visit-done',milestoneId:'milestone-done',milestoneTitle:'Crew handoff',milestoneVersion:2,status:'acknowledged',canAcknowledge:false,canOpenHandoff:true};
 const crewHandoffPath=base+'/projects/job-a/crew-dispatch/visit-done/completion-handoff';
 let punch={id:'punch-a',projectId:'job-b',jobTitle:'West site',title:'Door seal',version:2,status:'rework',canSubmit:true,ownAssignment:true,location:'West door',trade:'Seal',instructions:'Repair actual seal',beforeReference:'BEFORE-REF',afterReference:null as string|null};
 const punchPath=base+'/projects/job-b/punch-list/punch-a';
 const otherPunch={...punch,id:'punch-other',title:'Other worker hidden',canSubmit:false,ownAssignment:false,canReview:true};
 const blockedPunch={...punch,id:'punch-blocked',title:'My waiting repair',ownAssignment:true,canSubmit:false,openBlockerId:'native-blocker',blockerReason:'Await actual manager action'};
 let blockablePunch={...punch,id:'punch-blockable',title:'Blocked access repair',status:'open',openBlockerId:null as string|null,blockerReason:null as string|null};
 const foreignBlocked={...blockedPunch,id:'other-blocked',title:'Other blocked repair hidden',ownAssignment:false};
 const warranty={visitId:'visit-warranty',visitVersion:1,projectId:'job-w',projectTitle:'Warranty site',claimId:'claim-w',claimTitle:'Warranty fitting',claimVersion:1,claimStatus:'scheduled',status:'assigned',
   startsAt:'2027-01-01T09:30:00Z',endsAt:'2027-01-01T10:30:00Z',workNote:'Use the actual fitting.',canArrive:true};
 const warrantyPath=base+'/projects/job-w/warranty/claim-w/service-dispatch';
 let nativeVisit={id:warranty.visitId,status:'assigned',version:1,data:{projectId:warranty.projectId,claimId:warranty.claimId,assigneeId:'worker-a',startsAt:warranty.startsAt,endsAt:warranty.endsAt,workNote:warranty.workNote},canArrive:true,canSubmit:false,canAccept:false};
 let order={id:'scope-a',projectId:'job-c',projectTitle:'South site',title:'Roof direction',version:1,status:'issued',canRespond:true,due:'2027-01-03',edition:1,editionSha256:'c'.repeat(64),trade:'Roofing',workRole:'Installer',workArea:'South roof',scope:'Check actual roof edge clearance',clarificationAnswer:null as string|null,responseNote:null as string|null};
 const completedScope={...order,id:'scope-done',title:'Installed roof scope',version:2,status:'acknowledged',canRespond:false,editionSha256:'a'.repeat(64)};
 const scopePath=base+'/projects/job-c/subcontractor-work-orders/scope-done/work-completion';
 const scopeBasis={orderId:completedScope.id,orderVersion:completedScope.version,editionSha256:completedScope.editionSha256,assigneeId:'worker-a',startsAt:'2027-01-01T09:00:00Z',endsAt:'2027-01-01T10:00:00Z'};
 const scopeHash='b'.repeat(64);let scopeHistory:Record<string,unknown>[]=[];
 const correctionPath=base+'/projects/job-d/inspection-corrections/repair-a/capture-and-submit';
 let nativeCorrection={id:'repair-a',projectId:'job-d',projectTitle:'North site',inspectionId:'inspection-a',failureId:'failure-a',findings:'Repair bracket',version:1,status:'assigned',due:'2027-01-02',instructions:'Repair the bracket',proof:[] as Record<string,unknown>[],proofTruncated:false,submittedEvidenceId:null as string|null,submittedByMe:false};
 let failCorrection=true,writes=0;
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionFieldDay} from './src/components/industry/ConstructionFieldDay';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionFieldDay tenantId="${tenant}" canWrite={true} open={task=>{document.getElementById('handoff')!.textContent=task.kind+':'+task.projectId+':'+task.targetId;}}/>);`},write:false,bundle:true,outfile:'field-day.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',async route=>{
   const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><div id="handoff"></div>'});
   expect(r.headers()['x-tenant-id']).toBe(tenant);if(r.method()!=='GET')writes++;
   const headers={'cache-control':'private, no-store'};
   if(u.pathname===base+'/my-crew-work')return route.fulfill({headers,json:{assignments:[crew,crewHandoff],truncated:false}});
   if(u.pathname===crewVisitPath&&r.method()==='PATCH'){
    const c=r.postDataJSON();
    if(c.action==='acknowledge'){expect(c).toEqual({action:'acknowledge',expectedVersion:1});crew={...crew,version:2,status:'acknowledged',canAcknowledge:false,canReportBlocker:true};}
    else{expect(c).toEqual({action:'report_blocker',expectedVersion:2,expectedMilestoneVersion:1,reasonCode:'access_unavailable',reason:'Actual entrance access unavailable'});crew={...crew,version:3,status:'field_blocked',canReportBlocker:false,fieldBlockCode:c.reasonCode,fieldBlockReason:c.reason};}
    return route.fulfill({headers,json:{appointment:crew}});
   }
   if(u.pathname===base+'/punch-agenda')return route.fulfill({headers,json:{rows:[punch,otherPunch,blockedPunch,foreignBlocked,blockablePunch],truncated:false}});
   if(u.pathname===base+'/projects/job-b/punch-list/punch-blockable'&&r.method()==='PATCH'){
    const c=r.postDataJSON();expect(c).toEqual({action:'report_blocker',expectedVersion:2,reason:'Actual repair access is unavailable'});
    blockablePunch={...blockablePunch,version:3,canSubmit:false,openBlockerId:'actual-blocker',blockerReason:c.reason};
    return route.fulfill({headers,json:{record:{id:blockablePunch.id,version:3,status:'open',data:{projectId:'job-b',openBlockerId:'actual-blocker',blockerReason:c.reason}}}});
   }
   if(u.pathname===punchPath+'/capture-after-work'&&r.method()==='POST'){
    const c=r.postDataJSON();expect(c).toMatchObject({expectedVersion:2,reference:'SEAL-REF',observation:'Actual seal corrected',category:'correction',confirmedActualReference:true});
    punch={...punch,version:3,status:'ready',canSubmit:false,afterReference:'SEAL-REF'};
    return route.fulfill({headers,json:{receipt:{id:'punch-receipt',requestId:c.requestId,projectId:'job-b',punchId:'punch-a',afterEvidenceId:'after-proof',reference:c.reference,observed:c.observed,version:3,status:'ready'}}});
   }
   if(u.pathname===base+'/my-correction-work')return failCorrection?route.fulfill({status:503,headers,json:{error:'Unavailable'}}):route.fulfill({headers,json:{work:[nativeCorrection],truncated:false,unverified:0}});
   if(u.pathname===correctionPath&&r.method()==='POST'){
    const c=r.postDataJSON();expect(c).toMatchObject({expectedVersion:1,inspectionId:'inspection-a',failureId:'failure-a',reference:'BRACKET-REF',observation:'Actual bracket repaired',category:'correction',confirmedActualReference:true});
    nativeCorrection={...nativeCorrection,version:2,status:'submitted',submittedByMe:true,submittedEvidenceId:'proof-a'};
    return route.fulfill({headers,json:{receipt:{id:'capture-a',evidenceId:'proof-a',evidenceVersion:1,projectId:'job-d',correctionId:'repair-a',status:'submitted',version:2,...c}}});
   }
   if(u.pathname===base+'/my-warranty-service')return route.fulfill({headers,json:{work:[warranty],truncated:false,unverified:0}});
   if(u.pathname===warrantyPath)return route.fulfill({headers,json:{visits:[nativeVisit,{...nativeVisit,id:'other-visit',status:'proof_submitted',canAccept:true}]}});
   if(u.pathname===warrantyPath+'/'+warranty.visitId&&r.method()==='PATCH'){
    expect(r.postDataJSON()).toEqual({action:'arrive',expectedVersion:1});
    nativeVisit={...nativeVisit,version:2,status:'arrived',canArrive:false,canSubmit:true,data:{...nativeVisit.data,arrivedBy:'worker-a',arrivedAt:'2027-01-01T09:31:00Z'} as typeof nativeVisit.data};
    return route.fulfill({headers,json:{visit:nativeVisit}});
   }
   if(u.pathname===crewHandoffPath)return route.fulfill({headers,json:{appointmentId:crewHandoff.id,appointmentVersion:crewHandoff.version,milestoneVersion:crewHandoff.milestoneVersion,current:true,canOffer:true,canReview:false,offer:null,review:null,history:[]}});
   if(u.pathname===scopePath){
    if(r.method()==='POST'){const command=r.postDataJSON();expect(command).toMatchObject({action:'report',expectedBasisSha256:scopeHash,reference:'ROOF-PROOF',summary:'Installed the actual scoped material'});scopeHistory=[{...command,id:'saved-scope',basis:scopeBasis,basisSha256:scopeHash,recordedAt:'2027-01-01T10:00:00Z'}];return route.fulfill({headers,json:{receipt:scopeHistory[0]}});}
    return route.fulfill({headers,json:{orderId:completedScope.id,basis:scopeBasis,basisSha256:scopeHash,current:true,canReport:scopeHistory.length===0,canReview:false,history:scopeHistory}});
   }
   if(u.pathname===base+'/my-subcontractor-work/batch'&&r.method()==='POST'){
    const batch=r.postDataJSON();expect(batch.items).toHaveLength(1);
    const q=batch.items[0];expect(q).toMatchObject({projectId:order.projectId,id:order.id,editionSha256:order.editionSha256,command:{expectedVersion:1,decision:'clarification_requested',note:'Actual edge clearance needs clarification'}});
    order={...order,version:2,status:'clarification_requested',canRespond:false,responseNote:q.command.note};
    return route.fulfill({headers,json:{receipt:{id:'worker-batch',requestId:batch.requestId,items:[{projectId:q.projectId,id:q.id,editionSha256:q.editionSha256,requestId:q.command.requestId,version:2,status:q.command.decision,note:q.command.note,responseReceiptId:'worker-receipt'}]}}});
   }
   if(u.pathname===base+'/my-subcontractor-work')return route.fulfill({headers,json:{work:[order,completedScope],truncated:false,unverified:0}});
   return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Load my field day'}).click();await expect(page.getByRole('alert')).toContainText('field day is incomplete');await expect(page.getByText('Other worker hidden')).toHaveCount(0);
 await page.getByRole('button',{name:'Acknowledge scheduled visit: Crew start'}).click();
 const crewDesk=page.getByRole('region',{name:'My crew work across jobs'});
 await crewDesk.getByRole('button',{name:'Load exact assigned crew visit'}).click();
 await expect(crewDesk.getByText('East site / Crew start')).toBeVisible();await expect(crewDesk.getByText('East site / Crew handoff')).toHaveCount(0);
 await crewDesk.getByRole('button',{name:'Acknowledge this exact visit'}).click();await expect(crewDesk.getByRole('status')).toContainText('Exact appointment acknowledged.');
 await crewDesk.getByRole('button',{name:'Report an actual field blocker'}).click();await expect(page.getByRole('button',{name:'Close exact completion work'})).toBeDisabled();
 await crewDesk.getByLabel('Field blocker reason').selectOption('access_unavailable');await crewDesk.getByLabel('Actual field observation').fill('Actual entrance access unavailable');
 await crewDesk.getByRole('button',{name:'Save actual field blocker'}).click();await expect(crewDesk.getByRole('status')).toContainText('Actual field blocker recorded');await expect(crewDesk.getByText('Field blocker: Access unavailable - Actual entrance access unavailable')).toBeVisible();
 expect(writes).toBe(2);await page.getByRole('button',{name:'Close exact completion work'}).click();
 await page.getByRole('button',{name:'Record corrected after-work proof: Door seal'}).click();
 const punchDesk=page.getByRole('region',{name:'Exact assigned field punch repair'});
 await punchDesk.getByRole('button',{name:'Load exact assigned punch repair'}).click();
 await expect(punchDesk.getByText('West site / Door seal')).toBeVisible();await expect(punchDesk.getByText('Other worker hidden')).toHaveCount(0);
 await punchDesk.getByLabel('Actual after-work title').fill('Door seal repair');await punchDesk.getByLabel('Actual observed date').fill('2027-01-02');
 await punchDesk.getByLabel('After-work evidence category').selectOption('correction');await punchDesk.getByLabel('Actual after-work reference').fill('SEAL-REF');
 await punchDesk.getByLabel('Actual after-work findings').fill('Actual seal corrected');
 await expect(page.getByRole('button',{name:'Close exact completion work'})).toBeDisabled();
 await punchDesk.getByLabel('I recorded my actual later observation and reference for this exact assigned punch repair.').check();
 await punchDesk.getByRole('button',{name:'Record actual punch proof and submit'}).click();await expect(punchDesk.getByText('Exact actual after-work reference submitted for independent manager review.',{exact:false})).toBeVisible();
 await expect(punchDesk.getByText('Verified original receipt: SEAL-REF',{exact:false})).toBeVisible();
 await expect(punchDesk.getByRole('button',{name:'Review completed work'})).toHaveCount(0);expect(writes).toBe(3);
 await page.getByRole('button',{name:'Close exact completion work'}).click();
 await page.getByRole('button',{name:'Respond to the exact scope edition: Roof direction'}).click();
 const orderDesk=page.getByRole('region',{name:'My assigned subcontractor work'});
 await orderDesk.getByRole('button',{name:'Load exact assigned work direction'}).click();
 await expect(orderDesk.getByText('Check actual roof edge clearance',{exact:true})).toBeVisible();await expect(orderDesk.getByText('South site / Installed roof scope')).toHaveCount(0);
 await orderDesk.getByLabel('Response for Roof direction').selectOption('clarification_requested');
 await orderDesk.getByLabel('Response note for Roof direction').fill('Actual edge clearance needs clarification');
 await expect(page.getByRole('button',{name:'Close exact completion work'})).toBeDisabled();
 await orderDesk.getByLabel('I reviewed each selected actual scope and its individual response.').check();
 await orderDesk.getByRole('button',{name:'Review this work direction response'}).click();
 await orderDesk.getByRole('button',{name:'Record or recover exact work response'}).click();
 await expect(orderDesk.getByRole('status')).toContainText('Confirmed 1 internal worker response.');
 await expect(orderDesk.getByText('My prior response: Actual edge clearance needs clarification')).toBeVisible();
 expect(writes).toBe(4);await page.getByRole('button',{name:'Close exact completion work'}).click();
 failCorrection=false;await page.getByRole('button',{name:'Load my field day'}).click();await page.getByRole('button',{name:'Record fresh repair evidence: Repair bracket'}).click();
 await page.getByRole('button',{name:'Load exact assigned correction'}).click();await page.getByRole('button',{name:'Record new actual repair reference: North site'}).click();
 await expect(page.getByRole('button',{name:'Close exact completion work'})).toBeDisabled();
 await page.getByLabel('Actual repair reference title').fill('Bracket repair');await page.getByLabel('Actual repair observed date').fill('2027-01-02');
 await page.getByLabel('New actual repair reference').fill('BRACKET-REF');await page.getByLabel('Actual repair observation').fill('Actual bracket repaired');
 await page.getByLabel('I recorded this actual new repair observation and reference for this exact assigned inspection correction.').check();
 await page.getByRole('button',{name:'Record and submit actual repair reference'}).click();await expect(page.getByText('Actual new repair reference recorded and submitted for independent manager review.',{exact:false})).toBeVisible();
 await expect(page.getByText('Due 2027-01-02; submitted. Assignment: Repair the bracket')).toBeVisible();expect(writes).toBe(5);
 await page.getByRole('button',{name:'Close exact completion work'}).click();
 await expect(page.getByRole('alert')).toHaveCount(0);expect(writes).toBe(5);
 await expect(page.getByText('Other blocked repair hidden')).toHaveCount(0);
 await page.getByRole('button',{name:'Check my reported work blocker: My waiting repair'}).click();
 await page.getByRole('button',{name:'Load exact assigned punch repair'}).click();
 await expect(page.getByText('Work blocked: Await actual manager action.',{exact:false})).toBeVisible();
 await expect(page.getByRole('button',{name:'Record actual punch proof and submit'})).toHaveCount(0);
 await page.getByRole('button',{name:'Close exact completion work'}).click();
 await page.getByRole('button',{name:'Record actual after-work proof: Blocked access repair'}).click();
 await page.getByRole('button',{name:'Load exact assigned punch repair'}).click();
 await page.getByRole('button',{name:'Report actual punch work blocker'}).click();
 await page.getByLabel('Actual punch blocker observation').fill('Actual repair access is unavailable');
 await expect(page.getByRole('button',{name:'Close exact completion work'})).toBeDisabled();
 await page.getByRole('button',{name:'Record exact punch work blocker'}).click();
 await expect(page.getByText('Exact field blocker recorded.',{exact:false})).toBeVisible();
 await expect(page.getByText('Work blocked: Actual repair access is unavailable.',{exact:false})).toBeVisible();
 await expect(page.getByRole('button',{name:'Record actual punch proof and submit'})).toHaveCount(0);
 expect(writes).toBe(6);await page.getByRole('button',{name:'Close exact completion work'}).click();
 await page.getByRole('button',{name:'Record actual arrival or handback: Warranty fitting'}).click();
 await expect(page.getByRole('button',{name:'Load my field day'})).toBeDisabled();
 await page.getByRole('button',{name:'Record my arrival now'}).click();
 await expect(page.getByText('Server-stamped arrival recorded.')).toBeVisible();
 await expect(page.getByRole('button',{name:'Submit repair proof'})).toBeVisible();
 await expect(page.getByText('Record service acceptance',{exact:true})).toHaveCount(0);
 expect(writes).toBe(7);
 await page.getByRole('button',{name:'Close exact warranty visit'}).click();
 await page.getByRole('button',{name:'Report actual work or check completion handoff: Crew handoff'}).click();
 await page.getByText('Field-work completion handoff',{exact:true}).click();await page.getByRole('button',{name:'Load this handoff'}).click();
 await expect(page.getByRole('button',{name:'Send for internal review'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Load my field day'})).toBeDisabled();
 await page.getByRole('button',{name:'Close exact completion work'}).click();
 await page.getByRole('button',{name:'Check or report actual assigned scope completion: Installed roof scope'}).click();
 await page.getByText('Assigned scope completion and independent review',{exact:true}).click();await page.getByRole('button',{name:'Load exact scope completion'}).click();
 await page.getByLabel('Actual completed work date').fill(new Date().toISOString().slice(0,10));
 await page.getByLabel('Opaque proof reference').fill('ROOF-PROOF');await page.getByLabel('Actual completed scope summary').fill('Installed the actual scoped material');
 await page.getByLabel('I performed this scope and checked the exact reference.').check();await page.getByRole('button',{name:'Report actual scope completion'}).click();
 await expect(page.getByText('Exact scope completion receipt verified.',{exact:false})).toBeVisible();
 await expect(page.getByRole('button',{name:'Verify internal completed scope'})).toHaveCount(0);expect(writes).toBe(8);
 await page.getByRole('button',{name:'Close exact completion work'}).click();
 await page.getByRole('button',{name:'Open original warranty callback: Warranty fitting'}).click();
 await expect(page.locator('#handoff')).toHaveText('warranty:job-w:claim-w');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
