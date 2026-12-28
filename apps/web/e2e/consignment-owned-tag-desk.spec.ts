import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {readFileSync} from 'node:fs';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px scans owned custody tags and downloads an exact non-checkout label',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentOwnedTagDesk';
 const tenant='fixture-shop',row=(id,kind,sku,status='received')=>({id,tenantId:tenant,kind,status,version:2,title:'Synthetic item '+sku,data:{sku,binCode:'BACK/A1',condition:'good'}});
 localStorage.setItem('activeTenantId',tenant);createRoot(document.getElementById('root')).render(<C tenantId={tenant} records={[row('1','owned_stock_item','OWN-A'),row('2','owned_stock_item','AMBIG'),row('3','stock_item','AMBIG'),row('4','owned_stock_item','RETIRED','retired')]} canEdit={true}/>);`},write:false,bundle:true,outfile:'owned-tag.js',platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 let posts=0,mismatch=true;await page.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin!=='https://desk.invalid')return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
 if(u.pathname.endsWith('/owned-tag-reprint')){posts++;expect(route.request().postDataJSON()).toEqual({id:'1',version:2,sku:'OWN-A'});return route.fulfill({json:{id:'1',version:2,sku:'OWN-A',title:'Synthetic item OWN-A',ownership:'shop_owned',bin:mismatch?'WRONG/B1':'BACK/A1',condition:'good',checkoutAllowed:false}});}return route.abort();});
 await page.goto('https://desk.invalid');await page.addScriptTag({content:built.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 async function scan(tag:string){await page.getByLabel('Scan owned inventory tag').fill(tag);await page.getByRole('button',{name:'Find exact owned tag'}).click();}
 await scan('AMBIG');await expect(page.getByRole('alert')).toContainText('No unique shop-owned tag');expect(posts).toBe(0);
 await scan('RETIRED');await expect(page.getByText('This item is not eligible for a new custody label.')).toBeVisible();
 await scan('own-a');await expect(page.getByRole('region',{name:'Exact owned tag'})).toContainText('BACK/A1');
 await page.getByRole('button',{name:'Download owned barcode tag'}).click();await expect(page.getByRole('alert')).toContainText('does not match');
 mismatch=false;const download=page.waitForEvent('download');await page.getByRole('button',{name:'Download owned 4 x 2-inch custody tag'}).click();const file=await download;
 expect(file.suggestedFilename()).toBe('shop-owned-custody-4x2.html');const html=readFileSync((await file.path())!,'utf8');expect(html).toContain('SHOP-OWNED / CUSTODY ONLY / NO CHECKOUT');expect(html).toContain('Code 39 barcode');expect(html).not.toContain('acquisition cost');expect(posts).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
