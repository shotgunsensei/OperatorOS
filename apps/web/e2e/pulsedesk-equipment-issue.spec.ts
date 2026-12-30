import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
test('390px exact equipment issue routing prepares current data before explicit native ticket creation',async({page})=>{
 const web=resolve(import.meta.dirname,'..');
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
 import React from 'react';import {createRoot} from 'react-dom/client';import Workspace from './src/components/module-shells/PulseDeskServiceDeskWorkspace';
 createRoot(document.querySelector('main')).render(<Workspace tenantKey="synthetic" canWriteModule canManageModule view="tickets" requestHref={id=>'/tickets/'+id} routeHref={path=>'/pulsedesk'+path}/>);
 `},bundle:true,write:false,outdir:resolve(web,'test-results/equipment-issue-fixture'),jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'fixture',setup(plugin){
 plugin.onResolve({filter:/^@\/lib\/auth$|^@\/components\/AuthProvider$|^next\/(navigation|link)$|^\.\/OutcomeWorkflowAction$/},args=>({path:args.path,namespace:'fixture'}));
 plugin.onLoad({filter:/.*/,namespace:'fixture'},args=>{
 if(args.path==='@/components/AuthProvider')return {contents:'export const useAuth=()=>({user:{id:"fixture-agent"},captureIdentity:()=>()=>true})'};
 if(args.path==='next/navigation')return {contents:'export function usePathname(){return "/pulsedesk/assets/exact-asset/report-issue"}'};
 if(args.path==='next/link')return {contents:'export default function Link(props){return <a {...props}/>}',loader:'jsx',resolveDir:web};
 if(args.path==='./OutcomeWorkflowAction')return {contents:'export default function Action(){return null}'};
 return {contents:`
 export const getActiveTenantId=()=> 'synthetic';const equipment={id:'exact-asset',tenantId:'synthetic',version:3,status:'active',assetTag:'EQ-85',name:'Office scanner',locationLabel:'Room A',directoryOrganizationId:'company',directorySiteId:'site',departmentId:'dept'};
 export const moduleShellApi={pulsedesk:{
 listServiceTickets:async()=>({tickets:[],pagination:{total:0}}),getServiceConfiguration:async()=>({departments:[{id:'dept',name:'Operations',active:true}],queues:[],teams:[],slaPolicies:[],defaults:{statuses:['new'],priorities:['normal'],categories:['other'],types:['service_request']}}),
 listServiceAssets:async()=>({assets:[equipment]}),listServiceClients:async()=>({organizations:[{id:'company',name:'Company',type:'client'}]}),listServiceFacilities:async()=>({sites:[{id:'site',name:'Building A'}]}),
 listSavedViews:async()=>({savedViews:[]}),listAssignees:async()=>({assignees:[]}),listServiceContacts:async()=>({contacts:[]}),
 createServiceTicket:async input=>{window.createdIssue=input;return {id:'new-ticket',tenantId:'synthetic',status:'new',version:1,assetId:input.assetId,directoryOrganizationId:input.directoryOrganizationId,directorySiteId:input.directorySiteId,departmentId:input.departmentId,locationLabel:input.locationLabel};}
 }};
 `};
 });}}]});
 await page.setViewportSize({width:390,height:844});await page.setContent('<main></main>');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 const form=page.getByTestId('pulsedesk-service-ticket-create');await form.getByRole('button',{name:'Use recorded equipment routing'}).click();
 await expect(form.getByLabel('Operational request summary')).toHaveValue('Equipment issue: EQ-85 | Office scanner');await expect(form.getByLabel('Operational location')).toHaveValue('Room A');await expect(form.getByLabel('Service client')).toHaveValue('company');await expect(form.getByLabel('Facility',{exact:true})).toHaveValue('site');await expect(form.getByLabel('Department',{exact:true})).toHaveValue('dept');
 await expect(form.getByLabel('Operational request context')).toBeFocused();await form.getByLabel('Operational request context').fill('Observed paper feed error');expect(await page.evaluate(()=>(window as any).createdIssue)).toBeUndefined();
 await form.getByLabel(/I confirm this contains operational information/).check();await form.getByRole('button',{name:'Create ticket'}).click();
 await expect(page.getByRole('status').filter({hasText:'Ticket creation completed.'})).toBeVisible();
 expect(await page.evaluate(()=>(window as any).createdIssue)).toMatchObject({assetId:'exact-asset',expectedAssetVersion:3,directoryOrganizationId:'company',directorySiteId:'site',departmentId:'dept',locationLabel:'Room A',description:'Observed paper feed error',isPatientImpacting:false});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
