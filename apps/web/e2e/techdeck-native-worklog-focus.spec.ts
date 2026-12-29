import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const root=resolve(import.meta.dirname,'..'),req=createRequire(resolve(root,'package.json'));
test('390px exact ticket action opens native actual work log with quick entry and explicit confirmation',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:root,loader:'tsx',contents:`
 import React,{useState} from 'react'; import {createRoot} from 'react-dom/client'; import WorkLog from './src/components/module-shells/TechDeckWorkLog';
 const ticket={id:'synthetic-ticket',tenantId:'fixture',number:12,title:'Printer issue',version:3,status:'in_progress',assignedToUserId:'tech'};
 function Fixture(){const [request,setRequest]=useState(),[blocked,setBlocked]=useState(false),next=v=>setRequest({ticketId:ticket.id,version:v,requestId:crypto.randomUUID(),tenant:'fixture',actor:'tech'});return <><button disabled={blocked} onClick={()=>next(2)}>Stale card</button><button disabled={blocked} onClick={()=>next(3)}>Log actual work on #12</button><WorkLog tenant="fixture" actor="tech" tickets={[ticket]} requested={request} onBlocked={setBlocked}/></>;}createRoot(document.getElementById('root')).render(<Fixture/>);
 `},write:false,bundle:true,platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(root,'node_modules'),resolve(root,'../../node_modules')],alias:{'@':resolve(root,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))},plugins:[{name:'fixture-exact',setup(p){p.onResolve({filter:/^@\/lib\/auth$/},()=>({path:'auth',namespace:'fixture'}));p.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
 export const getActiveTenantId=()=> 'fixture'; export const moduleShellApi={techdeck:{get:async id=>({id,tenantId:'fixture',number:12,title:'Printer issue',version:3,status:'in_progress',assignedToUserId:'tech'}),recordWorkLog:async (tenant,id,commandId,input)=>{window.logCalls=(window.logCalls??0)+1;window.logPayload={tenant,id,commandId,input};return {ticketId:id,actorId:'tech',commandId,expectedVersion:input.expectedVersion,workedAt:input.workedAt,minutes:input.minutes,commentId:'comment-id',timeEntryId:'time-entry-id'};}}};
 ` }));}}]});
 await page.route('https://desk.invalid/fixture',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'}));
 await page.goto('https://desk.invalid/fixture');await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Stale card'}).click();await expect(page.getByText('Cannot verify this exact active assigned ticket.',{exact:false})).toBeVisible();await expect(page.getByLabel('Actual minutes')).toHaveCount(0);
 const card=page.getByRole('button',{name:'Log actual work on #12'});await card.click();await expect(page.getByLabel('Actual minutes')).toBeFocused();await expect(card).toBeDisabled();await page.getByRole('button',{name:'15 min',exact:true}).click();await expect(page.getByLabel('Actual minutes')).toHaveValue('15');await page.getByLabel('Internal work performed and next step').fill('Verified native test-page output.');
 await expect(page.getByRole('button',{name:'Save note and actual minutes'})).toBeDisabled();await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Save note and actual minutes'}).click();
 await expect(page.getByText('Completed work recorded:',{exact:false})).toBeVisible();await expect(card).toBeEnabled();expect(await page.evaluate(()=> (window as Window & {logCalls?:number}).logCalls)).toBe(1);
 expect(await page.evaluate(()=> (window as Window & {logPayload?:unknown}).logPayload)).toMatchObject({tenant:'fixture',id:'synthetic-ticket',input:{expectedVersion:3,minutes:15,note:'Verified native test-page output.',reviewed:true}});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});