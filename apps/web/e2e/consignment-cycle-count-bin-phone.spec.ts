import {expect,test,type Page} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
async function openCount(page:Page, mismatch=false){
  await page.setViewportSize({width:390,height:844});
  const bundle=await(require('esbuild') as typeof import('esbuild')).build({
    stdin:{resolveDir:web,loader:'tsx',contents:`
      import React,{useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import Count from './src/components/industry/ConsignmentCycleCount';
      const stock=(id,title,sku,binCode,status='on_floor')=>({id,title,kind:'stock_item',status,version:2,data:{sku,binCode}});
      const initialRecords=[stock('a','Jacket','TAG-A','A-01'),stock('b','Boots','TAG-B','B-01'),
        stock('u','Scarf','TAG-U',''),stock('s','Sold hat','TAG-S','A-01','sold'),
        stock('dup-a','Duplicate A','TAG-DUP','A-01'),stock('dup-b','Duplicate B','TAG-DUP','B-01'),
        stock('c','Blue coat','TAG-C','C-01'),stock('d','Red coat','TAG-D','C-01'),stock('e','Sold coat','TAG-E','C-01','sold'),
        ...Array.from({length:13},(_,i)=>stock('bulk'+i,'Bulk '+i,'BULK-'+i,'BIG-01'))];
      window.witness=[];
      function Fixture(){
       const [records,setRecords]=useState(initialRecords),[loading,setLoading]=useState(false);
       window.finishFixtureRefresh=()=>setLoading(false);
       window.changeFixtureStock=(id,patch)=>setRecords(rows=>rows.map(row=>row.id===id?{...row,...patch}:row));
       return <Count canEdit ops={{
        records,loading,working:false,reload:()=>setLoading(true),create:async (record,verify)=>{window.witness.push(record);
          const lines=JSON.parse(record.data.selection).map(([id,version,observation])=>{
            const item=records.find(row=>row.id===id);
            return {id,version,observation,sku:item.data.sku,title:item.title};
          });
          const seen=lines.filter(line=>line.observation==='seen').length;
          const saved={id:'sealed-fixture',kind:record.kind,status:'recorded',data:{
            reference:record.data.reference,discrepancy:record.data.discrepancy.trim(),sealedByMe:true,
            expectedCount:lines.length,seenCount:seen,missingCount:lines.length-seen,lines:JSON.stringify(
              ${mismatch} ? lines.map((line,i)=>i===0?{...line,version:line.version+1}:line):lines),
          }};
          if(verify&&!verify(saved))throw Error('The exact saved record could not be verified. Refresh before trying again.');
          return saved;
        }
      }}/>;
      }
      createRoot(document.getElementById('root')).render(<Fixture/>);
    `},bundle:true,write:false,outfile:'consignment-cycle-count-bin.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  });
  await page.setContent('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>');
  await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
}
test('phone manager narrows the expected floor count by bin without losing explicitly selected tags',async({page})=>{
  await openCount(page);
  const expected=page.getByRole('group',{name:'Expected on-floor items',exact:true});
  const bin=expected.getByRole('combobox',{name:'Filter expected items by bin'});
  await expect(bin).toBeVisible();
  await bin.selectOption({label:'A-01'});
  await expect(expected.getByRole('checkbox',{name:'TAG-A · Jacket'})).toBeVisible();
  await expect(expected.getByRole('checkbox',{name:/TAG-B|TAG-S|TAG-U/})).toHaveCount(0);
  const selector=expected.getByRole('textbox',{name:'Scan a tag to select an expected item'});
  await selector.fill('TAG-B',{timeout:3500});await selector.press('Enter');
  await expect(page.getByRole('alert')).toContainText('outside the selected bin');
  await selector.fill('TAG-DUP');await selector.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Duplicate tag');
  await selector.fill('TAG-S');await selector.press('Enter');
  await expect(page.getByRole('alert')).toContainText('not on the floor');
  await expect(expected.getByText('0 of 12 selected across all bins')).toBeVisible();
  await selector.fill('TAG-A');await selector.press('Enter');
  await expect(page.getByRole('status')).toContainText('Jacket selected; not counted yet.');
  await expect(expected.getByRole('checkbox',{name:'TAG-A · Jacket'})).toBeChecked();
  await expect(selector).toHaveValue('');
  await expect(selector).toBeFocused();
  await selector.fill('TAG-A');await selector.press('Enter');
  await expect(page.getByRole('status')).toContainText('already selected');
  await expect(expected.getByText('1 of 12 selected across all bins')).toBeVisible();
  await bin.selectOption({label:'B-01'});
  await expect(expected.getByText('1 of 12 selected across all bins')).toBeVisible();
  await expected.getByRole('checkbox',{name:'TAG-B · Boots'}).check();
  await bin.selectOption({label:'No bin recorded'});
  await expect(expected.getByRole('checkbox',{name:'TAG-U · Scarf'})).toBeVisible();
  await expect(expected.getByText('2 of 12 selected across all bins')).toBeVisible();

  await page.getByRole('button',{name:'Begin selected count'}).click();
  const scanner=page.getByRole('textbox',{name:'Scan exact count tag'});
  await expect(scanner).toBeFocused();
  await expect(page.getByText(/TAG-A · Jacket · Not checked/)).toBeVisible();
  await scanner.fill('TAG-U');await scanner.press('Enter');
  await expect(page.getByRole('alert')).toContainText('outside this count');
  await scanner.fill('TAG-A');await scanner.press('Enter');
  await expect(page.getByRole('status')).toContainText('Jacket counted.');
  await scanner.fill('TAG-B');await scanner.press('Enter');
  await expect(page.getByRole('status')).toContainText('Boots counted.');
  expect(await page.evaluate(()=>Reflect.get(window,'witness'))).toEqual([]);
  const seal=page.getByRole('form',{name:'Seal cycle count'});
  const reference=seal.getByRole('textbox',{name:'Count reference'});
  await reference.fill('opening bin spot check');
  await seal.getByRole('checkbox').check();
  await seal.getByRole('button',{name:'Seal reviewed count'}).click();
  await expect(page.getByRole('alert')).toContainText('Use a hyphen instead of a space',{timeout:3500});
  expect(await page.evaluate(()=>Reflect.get(window,'witness'))).toEqual([]);
  await expect(seal.getByRole('checkbox')).toBeChecked();
  await expect(page.getByText('Expected 2 · Present 2 · Missing 0')).toBeVisible();
  await reference.fill('  opening-bin/spot-check  ');
  await seal.getByRole('button',{name:'Seal reviewed count'}).click();
  await expect(page.getByRole('status')).toContainText('Count recorded.');
  const calls=await page.evaluate(()=>Reflect.get(window,'witness'));
  expect(calls).toHaveLength(1);
  expect(calls[0].data.reference).toBe('OPENING-BIN/SPOT-CHECK');
  expect(JSON.parse(calls[0].data.selection)).toEqual([['a',2,'seen'],['b',2,'seen']]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});


test('phone manager stages every eligible tag in one small named bin without counting it',async({page})=>{
  await openCount(page);
  const expected=page.getByRole('group',{name:'Expected on-floor items',exact:true});
  const bin=expected.getByRole('combobox',{name:'Filter expected items by bin'});
  const add=expected.getByRole('button',{name:/Add .* from this bin to count/});
  await expect(add).toHaveCount(0);
  await bin.selectOption({label:'No bin recorded'});
  await expected.getByRole('checkbox',{name:'TAG-U · Scarf'}).check();
  await expect(add).toHaveCount(0);
  await bin.selectOption({label:'BIG-01'});
  await expect(add).toBeDisabled();
  await expect(expected.getByText(/would exceed the 12-item count limit/)).toBeVisible();
  await bin.selectOption({label:'A-01'});
  await expect(add).toBeDisabled();
  await expect(expected.getByText(/missing or duplicate stock tags/)).toBeVisible();
  await bin.selectOption({label:'C-01'});
  await add.click();
  await expect(expected.getByText('3 of 12 selected across all bins')).toBeVisible();
  await expect(expected.getByRole('checkbox',{name:'TAG-C · Blue coat'})).toBeChecked();
  await expect(expected.getByRole('checkbox',{name:'TAG-D · Red coat'})).toBeChecked();
  await expect(expected.getByRole('checkbox',{name:/TAG-E/})).toHaveCount(0);
  await expect(add).toBeDisabled();
  await page.getByRole('button',{name:'Begin selected count'}).click();
  await expect(page.getByText('Expected 3 · Present 0 · Missing 0')).toBeVisible();
  await expect(page.getByText(/TAG-U · Scarf · Not checked/)).toBeVisible();
  await expect(page.getByText(/TAG-C · Blue coat · Not checked/)).toBeVisible();
  await expect(page.getByText(/TAG-D · Red coat · Not checked/)).toBeVisible();
  await expect(page.getByRole('button',{name:'Seal reviewed count'})).toBeDisabled();
  expect(await page.evaluate(()=>Reflect.get(window,'witness'))).toEqual([]);
  const scanner=page.getByRole('textbox',{name:'Scan exact count tag'});
  for(const tag of ['TAG-C','TAG-U']){await scanner.fill(tag);await scanner.press('Enter');}
  await page.getByRole('button',{name:'Mark missing: Red coat'}).click();
  await expect(page.getByText('Expected 3 · Present 2 · Missing 1')).toBeVisible();
  expect(await page.evaluate(()=>Reflect.get(window,'witness'))).toEqual([]);
  const seal=page.getByRole('form',{name:'Seal cycle count'});
  await seal.getByRole('textbox',{name:'Correction work reference'}).fill('opening-bin-check');
  await seal.getByRole('textbox',{name:'Discrepancy or follow-up note'}).fill('Recheck the adjacent rail.');
  await seal.getByRole('checkbox').check();
  await seal.getByRole('button',{name:'Seal reviewed count'}).click();
  await expect(page.getByRole('status')).toContainText('Count recorded.');
  const calls=await page.evaluate(()=>Reflect.get(window,'witness'));
  expect(calls).toHaveLength(1);
  expect(JSON.parse(calls[0].data.selection)).toEqual([['u',2,'seen'],['c',2,'seen'],['d',2,'missing']]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('phone counter can focus on unchecked tags and undo a mistaken scan without changing stock',async({page})=>{
  await openCount(page);
  const expected=page.getByRole('group',{name:'Expected on-floor items',exact:true});
  await expected.getByRole('checkbox',{name:'TAG-A · Jacket',exact:true}).check();
  await expected.getByRole('checkbox',{name:'TAG-B · Boots',exact:true}).check();
  await page.getByRole('button',{name:'Begin selected count'}).click();
  const scanner=page.getByRole('textbox',{name:'Scan exact count tag'});
  await scanner.fill('TAG-A');await scanner.press('Enter');
  await expect(page.getByText('Expected 2 · Present 1 · Missing 0')).toBeVisible();
  const filter=page.getByRole('checkbox',{name:'Show unchecked items only',exact:true});
  await filter.check({timeout:3000});
  await expect(page.getByText(/TAG-A · Jacket · Present/)).toHaveCount(0);
  await expect(page.getByText(/TAG-B · Boots · Not checked/)).toBeVisible();
  await expect(page.getByText('Expected 2 · Present 1 · Missing 0')).toBeVisible();
  await filter.uncheck();
  await page.getByRole('button',{name:'Undo present: Jacket',exact:true}).click();
  await expect(scanner).toBeFocused();
  await expect(page.getByRole('status')).toContainText('Jacket returned to unchecked.');
  await expect(page.getByText('Expected 2 · Present 0 · Missing 0')).toBeVisible();
  await expect(page.getByText(/TAG-A · Jacket · Not checked/)).toBeVisible();
  await expect(page.getByRole('button',{name:'Seal reviewed count'})).toBeDisabled();
  await scanner.fill('TAG-A');await scanner.press('Enter');
  await expect(page.getByText('Expected 2 · Present 1 · Missing 0')).toBeVisible();
  expect(await page.evaluate(()=>Reflect.get(window,'witness'))).toEqual([]);
});


test('phone manager keeps a reviewed count open when the receipt contains a different stock revision',async({page})=>{
  await openCount(page,true);
  await page.getByRole('checkbox',{name:'TAG-A · Jacket'}).check();
  await page.getByRole('button',{name:'Begin selected count'}).click();
  const scanner=page.getByRole('textbox',{name:'Scan exact count tag'});
  await scanner.fill('TAG-A');await scanner.press('Enter');
  const seal=page.getByRole('form',{name:'Seal cycle count'});
  await seal.getByRole('textbox',{name:'Count reference'}).fill('COUNT-EXACT');
  await seal.getByRole('checkbox').check();
  await seal.getByRole('button',{name:'Seal reviewed count'}).click();
  await expect(page.getByRole('alert')).toContainText('The exact saved record could not be verified',{timeout:2000});
  await expect(seal.getByRole('textbox',{name:'Count reference'})).toHaveValue('COUNT-EXACT');
  await expect(seal.getByRole('checkbox')).toBeChecked();
  await expect(page.getByText('Expected 1 · Present 1 · Missing 0')).toBeVisible();
  expect(await page.evaluate(()=>Reflect.get(window,'witness'))).toHaveLength(1);
});


test('phone counter rechecks only changed stock and preserves other observations',async({page})=>{
  await openCount(page);
  const expected=page.getByRole('group',{name:'Expected on-floor items',exact:true});
  for(const name of ['TAG-A · Jacket','TAG-B · Boots','TAG-U · Scarf'])await expected.getByRole('checkbox',{name,exact:true}).check();
  await page.getByRole('button',{name:'Begin selected count'}).click();
  const scanner=page.getByRole('textbox',{name:'Scan exact count tag'});
  for(const tag of ['TAG-A','TAG-B','TAG-U']){await scanner.fill(tag);await scanner.press('Enter');}
  const seal=page.getByRole('form',{name:'Seal cycle count'});
  const reference=seal.getByRole('textbox',{name:'Count reference'});
  const confirmed=seal.getByRole('checkbox');
  const save=seal.getByRole('button',{name:'Seal reviewed count'});
  await reference.fill('VERIFY-CURRENT');
  await confirmed.check();
  await page.getByRole('checkbox',{name:'Show unchecked items only'}).check();
  await page.getByRole('button',{name:'Refresh floor records'}).click();
  await expect(page.getByRole('status')).toContainText('Refreshing floor records');
  await page.evaluate(()=>{
    const change=Reflect.get(window,'changeFixtureStock');
    change('a',{version:3,data:{sku:'TAG-A',binCode:'C-01'}});
    change('u',{version:3,status:'sold'});
    Reflect.get(window,'finishFixtureRefresh')();
  });
  await expect(save).toBeDisabled();
  await expect(page.getByText('This exact tag is no longer uniquely available on the floor.')).toBeVisible();
  await expect(page.getByText(/TAG-A · Jacket · Needs a fresh observation/)).toBeVisible();
  await page.getByRole('button',{name:'Use current tag: Jacket'}).click();
  await page.getByRole('button',{name:'Remove from count: Scarf'}).click();
  await expect(reference).toHaveValue('VERIFY-CURRENT');
  await expect(page.getByText('Expected 2 · Present 1 · Missing 0')).toBeVisible();
  await expect(save).toBeDisabled();
  await scanner.fill('TAG-A');await scanner.press('Enter');
  await expect(page.getByText('Expected 2 · Present 2 · Missing 0')).toBeVisible();
  await expect(confirmed).not.toBeChecked();
  await expect(save).toBeDisabled();
  await confirmed.check();
  await save.click();
  await expect(page.getByRole('status')).toContainText('Count recorded.');
  const calls=await page.evaluate(()=>Reflect.get(window,'witness'));
  expect(calls).toHaveLength(1);
  expect(JSON.parse(calls[0].data.selection)).toEqual([['a',3,'seen'],['b',2,'seen']]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
