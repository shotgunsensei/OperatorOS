import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {parsePetNativeImport,type PetImportPreview,type PetImportReceipt} from '../../../packages/sdk/src/pet-native-migration.js';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('desktop reviews exact source and 390px manager commits native intake and recovers lost response without repeating',async({page})=>{
 const origin='http://127.0.0.1:41879',path='/api/modules/pet-service-manager/industry-operations/native-import';
 const ids=Array.from({length:10},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const [tenant,manager,houseId,petId,newId,b1,b2,b3,receiptId]=ids,namespace='legacy-2026';
 const csv=['type,reference,household_ref,name,species,native_id','household,H1,,Existing house,,'+houseId,
  'pet,P1,H1,Existing dog,Dog,'+petId,'pet,P2,H1,New cat,Cat,','pet,P2,H1,New cat,Cat,'].join('\n');
 const local=parsePetNativeImport(csv),sourceDigest='a'.repeat(64),previewDigest='b'.repeat(64);
 const preview:PetImportPreview={tenantId:tenant,namespace,sourceDigest,previewDigest,households:1,pets:2,repeated:1,created:1,linked:2,existing:0,blocked:0,canCommit:true,
  rows:local.rows.map(r=>({...r,action:r.nativeId?'link':'create',recordId:r.nativeId,recordVersion:r.nativeId?1:null,reason:r.nativeId?'Exact existing UUID verified.':'Create one native record.'}))};
 let saved:PetImportReceipt|null=null,writes=0,previews=0,reads=0;
 const records=[{id:houseId,tenantId:tenant,kind:'household',title:'Existing house',status:'active',version:1,data:{handoff:'PRIVATE note'}},
  {id:petId,tenantId:tenant,kind:'pet_profile',title:'Existing dog',status:'active',version:1,data:{householdId:houseId,species:'Dog'}}];
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import Import from './src/components/industry/PetNativeImport';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<Import tenantId={"+JSON.stringify(tenant)+"} canManage ready records={"+JSON.stringify(records)+"} reload={()=>{window.refreshCount=(window.refreshCount??0)+1}}/>);"},
  bundle:true,write:false,outfile:'pet-native-intake-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-identity',setup(b){
   b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:"+JSON.stringify(manager)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));
  }}]});
 const setup=async()=>{
  await page.goto(origin+'/manager');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  await page.locator('summary').filter({hasText:'Reviewed native household and pet CSV intake'}).click();
 };
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/manager')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private, no-store'}});
  if(url.pathname===path+'/preview'){previews++;expect(req.postDataJSON()).toEqual({namespace,csv,expectedHouseholds:1,expectedPets:2});return answer(preview);}
  if(url.pathname===path+'/commit'){
   writes++;const cmd=req.postDataJSON();expect(cmd).toEqual({namespace,csv,expectedHouseholds:1,expectedPets:2,requestId:cmd.requestId,sourceDigest,previewDigest,confirmed:true});
   saved={requestId:cmd.requestId,receiptId,namespace,sourceDigest,previewDigest,recordedAt:new Date().toISOString(),households:1,pets:2,repeated:1,created:1,linked:2,existing:0,rows:[
    {ref:'H1',kind:'household',nativeId:houseId,householdId:null,version:1,bindingId:b1,created:false,newBinding:true},
    {ref:'P1',kind:'pet',nativeId:petId,householdId:houseId,version:1,bindingId:b2,created:false,newBinding:true},
    {ref:'P2',kind:'pet',nativeId:newId,householdId:houseId,version:1,bindingId:b3,created:true,newBinding:true}]};return route.abort('failed');
  }
  if(url.pathname===path+'/receipt'){reads++;return saved&&url.searchParams.get('requestId')===saved.requestId?answer({tenantId:tenant,receipt:saved}):answer({},404);}
  return answer({},404);
 });
 await page.setViewportSize({width:1280,height:900});await setup();
 await page.getByLabel('Source-system namespace').fill(namespace);await page.getByLabel('Paste native intake CSV').fill(csv);
 await page.getByLabel('Independent household source total').fill('1');await page.getByLabel('Independent pet source total').fill('1');
 await page.getByRole('button',{name:'Review exact native intake'}).click();
 await expect(page.getByRole('status')).toContainText('Independent totals differ');expect(previews).toBe(0);
 await page.getByLabel('Independent pet source total').fill('2');await page.getByRole('button',{name:'Review exact native intake'}).click();
 const plan=page.getByRole('region',{name:'Exact native intake plan'});await expect(plan).toContainText('1 exact repeats excluded');
 await expect(plan).toContainText('Command ID (keep for recovery)');await expect(plan).toContainText('Link exact existing UUID');await expect(plan).toContainText('Create native record');
 await expect(plan.getByRole('button',{name:'Commit reviewed native intake'})).toBeDisabled();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
 await page.setViewportSize({width:390,height:844});
 await expect(plan).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 await plan.getByRole('checkbox').check();await plan.getByRole('button',{name:'Commit reviewed native intake'}).click();
 const receipt=page.getByRole('region',{name:'Recorded native intake receipt'});await expect(receipt).toContainText(receiptId);
 await expect(receipt).toContainText('1 created');await expect(receipt).toContainText(newId);
 await expect(page.getByRole('status')).toContainText('Exact native intake receipt recorded');
 expect(writes).toBe(1);expect(reads).toBe(1);
 expect(await page.evaluate(()=>Number((window as any).refreshCount??0))).toBe(0);
 await receipt.getByRole('button',{name:'Refresh native records'}).click();
 expect(await page.evaluate(()=>Number((window as any).refreshCount??0))).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 const requestId=(saved as PetImportReceipt|null)?.requestId;expect(requestId).toBeTruthy();
 await setup();await page.getByLabel('Import command ID for receipt recovery').fill(requestId!);
 await page.getByRole('button',{name:'Reopen exact import receipt'}).click();
 await expect(receipt).toContainText(receiptId);await expect(page.getByRole('status')).toContainText('Exact historical import receipt reopened');
 expect(writes).toBe(1);expect(reads).toBe(2);
});
