import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';

const root=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(root,'package.json'));
const origin='http://127.0.0.1:55497';

test('390px Pet migration finds the exact local correction without uploading or retaining another review',async({page})=>{
 const palette=readFileSync(resolve(root,'src/components/SaasLayout.tsx'),'utf8').match(/const colors = \{[\s\S]*?\n\};/)?.[0];
 if(!palette)throw new Error('Could not load the canonical palette for the Pet component');
 const bundle=await build({stdin:{loader:'tsx',resolveDir:root,contents:`
  import React from 'react'; import {createRoot} from 'react-dom/client';
  import {PetMigrationPreview} from './src/components/industry/PetMigrationPreview';
  const ui=createRoot(document.getElementById('root'));
  window.showMigration=(tenant,manager)=>{
    window.selectedShop=tenant;
    ui.render(<PetMigrationPreview tenantId={tenant} canManage={manager}/>);
  };
  window.showMigration('fixture-shop-a',true);
 `},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"'},
 alias:{'@':resolve(root,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
 plugins:[{name:'isolated-pet-migration-context',setup(plugin){
  plugin.onResolve({filter:/(?:^|[\\/])components[\\/]SaasLayout(?:\.tsx)?$/},()=>({path:'palette',namespace:'pet-palette'}));
  plugin.onLoad({filter:/.*/,namespace:'pet-palette'},()=>({loader:'js',contents:'export '+palette}));
  plugin.onResolve({filter:/^@\/(components\/AuthProvider|lib\/auth)$/},args=>({path:args.path,namespace:'pet-context'}));
  plugin.onLoad({filter:/.*/,namespace:'pet-context'},args=>({loader:'js',contents:args.path.endsWith('AuthProvider')
   ? `const user={id:'fixture-manager'};export const useAuth=()=>({user,loading:false,captureIdentity:()=>()=>true});`
   : `export const getActiveTenantId=()=>window.selectedShop;`}));
 }}]});
 const outbound:string[]=[];
 const errors:string[]=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',route=>{
  const req=route.request();
  if(req.url()===origin+'/'&&req.method()==='GET')return route.fulfill({contentType:'text/html',
   body:'<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><div id="root"></div></html>'});
  outbound.push(req.method()+' '+req.url());
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto(origin);
 await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path==='<stdout>'||file.path.endsWith('.js'))!.text});
 const dryRun=page.getByText('Migration dry run',{exact:true});
 await dryRun.click();
 const results=page.getByRole('region',{name:'Migration preview results'});
 const csv=[
  'type,reference,household_ref,pet_ref,name,species,opening_credits',
  'household,H-A,,,Synthetic private household,,',
  'pet,P-A,H-A,,Synthetic private pet,Dog,',
  '',
  'pet,P-B,missing,,Synthetic missing pet,Cat,',
  'open_credit,C-A,,P-A,,,0',
 ].join('\r\n');
 const file=page.getByLabel('Local CSV file');
 await file.setInputFiles({name:'private-fixture.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
 await page.getByRole('button',{name:'Validate locally'}).click();
 await expect(results.getByText('2 ready to review · 0 exact repeats · 1 blocked · 1 incomplete')).toBeVisible();
 await expect(results.getByText(/Synthetic private/)).toHaveCount(0);
 await results.getByLabel('Show migration rows').selectOption('corrections');
 await expect(results.getByText('2 of 4 source rows shown')).toBeVisible();
 const line=results.getByLabel('Exact CSV line');
 await line.fill('5');
 await expect(results.getByText(/Line 5 · P-B · pet/)).toBeVisible();
 await expect(results.getByText(/Line 6 ·/)).toHaveCount(0);
 await line.fill('4');
 await expect(results.getByText('No rows match this line and filter.')).toBeVisible();
 await results.getByText('Compare with source totals',{exact:true}).click();
 await results.getByLabel('Households',{exact:true}).fill('1');
 await results.getByLabel('Pets',{exact:true}).fill('1');
 const credits=results.getByLabel('Opening credits',{exact:true});
 await credits.fill('0');
 await results.getByRole('button',{name:'Compare totals locally'}).click();
 await expect(results.getByRole('status')).toContainText('Not reconciled');
 await line.fill('6');
 await expect(credits).toHaveValue('0');
 await expect(results.getByRole('status')).toContainText('Not reconciled');
 const [download]=await Promise.all([page.waitForEvent('download'),
  results.getByRole('button',{name:'Download correction checklist'}).click()]);
 expect(download.suggestedFilename()).toBe('pet-migration-corrections.csv');
 const stream=await download.createReadStream();
 expect(stream).not.toBeNull();
 const bytes:Buffer[]=[];
 for await(const chunk of stream!)bytes.push(Buffer.from(chunk));
 const body=Buffer.concat(bytes).toString('utf8');
 expect(body).toContain('5,incomplete,');
 expect(body).toContain('6,blocked,');
 expect(body).not.toMatch(/P-B|C-A|Synthetic|private-fixture/);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 const oversizedView=['type,reference,household_ref,pet_ref,name,species,opening_credits',
   ...Array.from({length:28},(_,i)=>'household,H-'+(i+1)+',,,Synthetic group '+(i+1)+',,')].join('\n');
 await file.setInputFiles({name:'large-preview.csv',mimeType:'text/csv',buffer:Buffer.from(oversizedView)});
 await page.getByRole('button',{name:'Validate locally'}).click();
 await expect(results.getByText('Rows 1–25 of 28 matching source rows')).toBeVisible();
 await expect(results.getByText(/Line 27 · H-26/)).toHaveCount(0);
 const nextRows=results.getByRole('button',{name:'Next rows'});
 expect((await nextRows.boundingBox())?.height??0).toBeGreaterThanOrEqual(44);
 await nextRows.click();
 await expect(results.getByRole('heading',{name:'Matching source rows'})).toBeFocused();
 await expect(results.getByText('Rows 26–28 of 28 matching source rows')).toBeVisible();
 await expect(results.getByText(/Line 27 · H-26/)).toBeVisible();
 await line.fill('2');
 await expect(results.getByText(/Line 2 · H-1 · household/)).toBeVisible();
 await line.fill('');
 await expect(results.getByText('Rows 1–25 of 28 matching source rows')).toBeVisible();
 const switchShop=(shop:string,manager:boolean)=>page.evaluate(({shop,manager})=>
  (window as typeof window&{showMigration:(shop:string,manager:boolean)=>void}).showMigration(shop,manager),{shop,manager});
 await switchShop('fixture-shop-b',false);
 await expect(dryRun).toHaveCount(0);
 await switchShop('fixture-shop-b',true);
 await expect(dryRun).toBeVisible();
 await expect(results).toHaveCount(0);
 expect(outbound).toEqual([]);
 expect(errors).toEqual([]);
});
