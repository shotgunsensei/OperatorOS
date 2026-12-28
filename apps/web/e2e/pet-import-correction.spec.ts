import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px manager loads original import, corrects unused pet identity, recovers exact retained native UUID',async({page})=>{
 const [tenant,manager,importId,nativeId,houseId,bindingId,houseBinding,receiptId,correctionReceiptId]=Array.from({length:9},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42689',endpoint='/api/modules/pet-service-manager/industry-operations/native-import',reviewDigest='a'.repeat(64);
 const original={receiptId,requestId:importId,namespace:'legacy',rows:[{nativeId:houseId,ref:'H1',kind:'household',householdId:null,version:1,bindingId:houseBinding,created:true,newBinding:true},{nativeId,ref:'P1',kind:'pet',householdId:houseId,version:1,bindingId,created:true,newBinding:true}]};
 const source={importRequestId:importId,nativeId,correctedName:'Corrected pet',correctedSpecies:'Dog',reason:'source_name_and_species_error'};
 const view={tenantId:tenant,...source,namespace:'legacy',ref:'P1',kind:'pet',bindingId,receiptId,originalVersion:1,newVersion:2,oldName:'Old pet',oldSpecies:'Cat',retainedPets:0,reviewDigest};
 let writes=0,commandId='';
 const records=[{tenantId:tenant,id:nativeId,title:'Old pet',kind:'pet_profile',status:'active',version:1,data:{species:'Cat',householdId:houseId}},{tenantId:tenant,id:houseId,title:'Old home',kind:'household',status:'active',version:1,data:{}}];
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PetImportCorrection} from './src/components/industry/PetImportCorrection';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetImportCorrection tenantId="+JSON.stringify(tenant)+" ready records={"+JSON.stringify(records)+"} reload={()=>{}}/>);"},
  bundle:true,write:false,outfile:'pet-import-correction-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:"+JSON.stringify(manager)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private,no-store'}});
  if(url.pathname===endpoint+'/receipt'){expect(url.searchParams.get('requestId')).toBe(importId);return answer({tenantId:tenant,receipt:original});}
  if(url.pathname===endpoint+'/correction/preview'){expect(req.postDataJSON()).toEqual(source);return answer(view);}
  if(url.pathname===endpoint+'/correction'){writes++;const p=req.postDataJSON();expect(p).toEqual({...source,commandId:p.commandId,reviewDigest,confirmed:true});commandId=p.commandId;return route.abort('failed');}
  if(url.pathname===endpoint+'/correction/receipt'){expect(url.searchParams.get('commandId')).toBe(commandId);return answer({tenantId:tenant,receipt:{...view,correctionReceiptId,commandId,recordedAt:'2026-12-28T12:00:00Z',currentVersion:2,currentName:'Corrected pet',currentSpecies:'Dog'}});}
  return answer({},404);
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('Correct unused imported pet intake identity',{exact:true}).click();await page.getByLabel('Original native import command ID').fill(importId);await page.getByRole('button',{name:'Load original created records'}).click();
 await page.getByLabel('Exact imported record').selectOption(nativeId);await expect(page.getByLabel('Corrected display name')).toHaveValue('Old pet');await page.getByLabel('Corrected display name').fill('Corrected pet');
 await page.getByLabel('Corrected species').selectOption('Dog');await page.getByLabel('Correction reason').selectOption('source_name_and_species_error');await page.getByRole('button',{name:'Review exact source identity correction'}).click();
 const review=page.getByRole('region',{name:'Exact import correction preview'});await expect(review).toContainText('Old pet (Cat) to Corrected pet (Dog)');await expect(review.getByRole('button',{name:'Apply exact import identity correction'})).toBeDisabled();
 await review.getByRole('checkbox').check();await review.getByRole('button',{name:'Apply exact import identity correction'}).click();
 await expect(page.getByRole('region',{name:'Recorded import identity correction'})).toContainText(nativeId);await expect(page.getByRole('status')).toContainText('no records deleted, reassigned or credited');expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
