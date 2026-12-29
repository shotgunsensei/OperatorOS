import {test,expect} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
test('390px StudyForge exact completed plan decision recovers after reload without second activity',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42169',tenant='study-tenant',user='study-user',setId='set-a',planId='plan-a';
 const first={id:'session-a',tenantId:tenant,planId,title:'Cell structure',focus:'Review the exact assigned lesson.',position:0,estimatedMinutes:25,scheduledFor:'2026-12-29',completedAt:null,completedByUserId:null,version:1};
 const sessions=[first,{...first,id:'session-b',title:'Membrane function',position:1}];let saved:any=first,writes=0,reads=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from'react';import{createRoot}from'react-dom/client';import Desk from './src/components/module-shells/StudyForgePlanWorkday';localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});createRoot(document.getElementById('root')!).render(<Desk tenantId=${JSON.stringify(tenant)} userId=${JSON.stringify(user)} setId=${JSON.stringify(setId)} planId=${JSON.stringify(planId)} title='Biology' sessions={${JSON.stringify(sessions)}} canWrite={true} disabled={false} onSaved={()=>{}}/>);`},bundle:true,write:false,outfile:'fixture.js',platform:'browser',format:'iife',jsx:'automatic',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
 await page.route('**/*',async route=>{const req=route.request(),u=new URL(req.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});if(u.pathname.startsWith('/app-brand/'))return route.abort();expect(req.headers()['x-tenant-id']).toBe(tenant);
  if(u.pathname.endsWith('/plan-sessions/session-a')&&req.method()==='GET'){reads++;return route.fulfill({json:{studySetId:setId,session:saved}});}
  if(u.pathname.endsWith('/plan-sessions/session-a/complete')&&req.method()==='PATCH'){writes++;expect(req.postDataJSON()).toEqual({completed:true,expectedVersion:1});saved={...first,version:2,completedAt:'2026-12-29T12:00:00Z',completedByUserId:user};return route.abort('failed');}
  throw Error('Unexpected '+u.pathname);});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await expect(page.getByRole('button',{name:'Complete',exact:true})).toBeDisabled();await page.getByLabel('I completed the work described in this exact session.').check();await page.getByRole('button',{name:'Complete',exact:true}).click();
 await expect(page.getByRole('alert')).toBeVisible();expect(writes).toBe(1);
 await page.reload();await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByRole('button',{name:'Check original plan decision'}).click();
 await expect(page.getByText('Exact native plan decision confirmed without another write.')).toBeVisible();await expect(page.getByText('1 of 2 sessions complete / 25 estimated minutes remaining.')).toBeVisible();await expect(page.getByRole('button',{name:'Reopen',exact:true})).toBeVisible();expect(writes).toBe(1);expect(reads).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
