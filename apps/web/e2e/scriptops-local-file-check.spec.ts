import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {createHash} from 'node:crypto';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px technician compares exact staged script bytes locally and clears stale review without uploading',async({page})=>{
 const origin='https://local-script-check.invalid',tenant='tenant-a',script=Buffer.from('# Synthetic read-only fixture\n'),sha=createHash('sha256').update(script).digest('hex');
 const build=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ScriptOpsLocalFileCheck} from './src/components/module-shells/ScriptOpsLocalFileCheck';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ScriptOpsLocalFileCheck edition={{id:'script-a',expectedVersion:2,expectedSha256:'${sha}'}}/>);`},write:false,bundle:true,outfile:'scriptops-local-file-check.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))},plugins:[{name:'synthetic-identity',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:'const identity={user:{id:"operator-a"},captureIdentity:()=>()=>true};export function useAuth(){return identity;}' }));}}]});
 const unexpected:string[]=[];
 await page.route('**/*',async route=>{const url=new URL(route.request().url());if(url.origin===origin&&url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});unexpected.push(route.request().method()+':'+url.pathname);return route.abort();});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:build.outputFiles[0].text});
 const desk=page.getByRole('region',{name:'Check a local script file'}),file=desk.getByLabel('Select the local script to compare');
 await file.setInputFiles({name:'reviewed.ps1',mimeType:'text/plain',buffer:script});await expect(desk.getByRole('status')).toContainText('Exact file bytes match');await expect(desk.getByRole('status')).toContainText(sha);
 await file.setInputFiles({name:'reviewed.ps1',mimeType:'text/plain',buffer:Buffer.from(script.toString()+'# Changed')});await expect(desk.getByRole('status')).toContainText('File does not match the reviewed edition');
 await desk.getByRole('button',{name:'Clear local comparison'}).click();await expect(desk.getByRole('status')).toHaveCount(0);
 await file.setInputFiles({name:'reviewed.ps1',mimeType:'text/plain',buffer:script});await expect(desk.getByRole('status')).toContainText('Exact file bytes match');
 await page.evaluate(()=>{localStorage.setItem('activeTenantId','tenant-b');window.dispatchEvent(new Event('storage'));});await expect(desk.getByRole('status')).toHaveCount(0);
 expect(unexpected).toEqual([]);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
