import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const {build}=req('esbuild') as typeof import('esbuild');
let bundle:string;
test.beforeAll(async()=>{
  const result=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {PetOwnerHomeworkReceipt} from './src/components/industry/PetOwnerHomeworkReceipt';
    createRoot(document.getElementById('root')).render(<PetOwnerHomeworkReceipt/>);
  `},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],bundle:true,write:false,outfile:'pet-owner-homework-fixture.js',
    format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  bundle=result.outputFiles.find(item=>item.path.endsWith('.js'))!.text;
});
test('390px homework receipt checks the exact edition and clears it when no longer available',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const digest='a'.repeat(64), receipt='2027-05-01T11:00:00.000Z';
  const material={pet:'Synthetic Moss',label:'One calm step',instructions:'Practice one calm step.',video:'https://vimeo.com/1234567',revision:3};
  let acknowledged=false, unavailable=false;
  const writes:unknown[]=[];
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.hostname!=='pet-projection.invalid')return route.abort();
    if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    expect(url.search).toBe('');
    expect(route.request().headers()['x-tenant-id']).toBeUndefined();
    if(!url.pathname.startsWith('/api/pet-owner-homework-pilot'))return route.abort();
    if(unavailable)return route.fulfill({status:404,json:{error:'Not found'}});
    if(route.request().method()==='POST'){
      writes.push(route.request().postDataJSON());
      acknowledged=true;
      return route.fulfill({status:201,json:{acknowledgedAt:receipt,meaning:'receipt_only'}});
    }
    return route.fulfill({json:{material,digest,acknowledgedAt:acknowledged?receipt:null}});
  });
  await page.goto('http://pet-projection.invalid/fixture');
  await page.addScriptTag({content:bundle});
  const desk=page.getByRole('region',{name:'Private Pet homework release'});
  await desk.getByRole('button',{name:'Check current homework'}).click();
  const edition=desk.getByRole('article',{name:'Released homework edition'});
  await expect(edition.getByText('Synthetic Moss · Edition 3')).toBeVisible();
  await expect(edition.getByText(material.instructions)).toBeVisible();
  await expect(edition.getByRole('link')).toHaveCount(0);
  const button=edition.getByRole('button',{name:'Acknowledge receipt'});
  await expect(button).toBeDisabled();
  await edition.getByRole('checkbox').check();
  await button.click();
  await expect(edition.getByRole('status')).toContainText('Practice completion is not recorded');
  expect(writes).toEqual([{digest,consent:'received_homework_edition_v1'}]);
  expect(await desk.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  unavailable=true;
  await desk.getByRole('button',{name:'Check current homework'}).click();
  await expect(desk.getByRole('status')).toContainText('No current homework release');
  await expect(edition).toHaveCount(0);
  expect(await page.evaluate(()=>[localStorage.length,sessionStorage.length])).toEqual([0,0]);
});
