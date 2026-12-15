import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
test('phone manager narrows the expected floor count by bin without losing explicitly selected tags',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const bundle=await(require('esbuild') as typeof import('esbuild')).build({
    stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import Count from './src/components/industry/ConsignmentCycleCount';
      const stock=(id,title,sku,binCode,status='on_floor')=>({id,title,kind:'stock_item',status,version:2,data:{sku,binCode}});
      const records=[stock('a','Jacket','TAG-A','A-01'),stock('b','Boots','TAG-B','B-01'),
        stock('u','Scarf','TAG-U',''),stock('s','Sold hat','TAG-S','A-01','sold'),
        stock('dup-a','Duplicate A','TAG-DUP','A-01'),stock('dup-b','Duplicate B','TAG-DUP','B-01')];
      window.witness=[];
      createRoot(document.getElementById('root')).render(<Count canEdit ops={{
        records,working:false,create:async record=>{window.witness.push(record);}
      }}/>);
    `},bundle:true,write:false,outfile:'consignment-cycle-count-bin.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  });
  await page.setContent('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>');
  await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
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
  await seal.getByRole('textbox',{name:'Count reference'}).fill('opening bin spot check');
  await seal.getByRole('checkbox').check();
  await seal.getByRole('button',{name:'Seal reviewed count'}).click();
  await expect(page.getByRole('status')).toContainText('Count recorded.');
  const calls=await page.evaluate(()=>Reflect.get(window,'witness'));
  expect(calls).toHaveLength(1);
  expect(JSON.parse(calls[0].data.selection)).toEqual([['a',2,'seen'],['b',2,'seen']]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
