import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test('Food Truck phone blocks inconsistent receipt exports and preserves the original verified file',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const web=resolve(import.meta.dirname,'..'),origin='https://receipt.fixture.test';
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
    import Receipt from './src/components/industry/FoodTruckReceiptPrint';
    function Fixture(){
      const [exact,setExact]=useState(false);
      const receipt={id:'receipt-example',orderId:'order-example',issuedAt:'2026-12-20T11:00:00.000Z',
        drawerId:'internal-should-not-export',stationId:'internal-station',channel:'walk-up' as const,totalCents:567,
        quote:{totalCents:567,taxCents:42,tipCents:0,lines:[{name:'Fresh bowl',quantity:1,lineCents:525}]},
        tenders:[{receivedCents:600,appliedCents:exact?567:566,changeCents:exact?33:34}]};
      return <><button onClick={()=>setExact(true)}>Load verified receipt</button><Receipt key={String(exact)} receipt={receipt}/></>;
    }
    Object.defineProperty(navigator,'canShare',{value:()=>true});
    Object.defineProperty(navigator,'share',{value:async({files})=>{
       const output=document.getElementById('test-share-result');
       if(output)output.textContent=await files[0].text();
    }});
    createRoot(document.getElementById('root')!).render(<Fixture/>);
  `},bundle:true,write:false,outfile:'food-receipt-export.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  await page.route('**/*',route=>route.request().url()===origin+'/'?route.fulfill({
    contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div><pre id="test-share-result"></pre>',
  }):route.abort());
  await page.goto(origin);
  await page.addScriptTag({content:code.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  const desk=page.getByRole('region',{name:'Print paid receipt'});
  const downloads:string[]=[];
  page.on('download',file=>downloads.push(file.suggestedFilename()));
  for(const action of ['Preview paid receipt','Download original receipt','Share original receipt']){
    await desk.getByRole('button',{name:action,exact:true}).click();
    await expect(desk.getByRole('alert')).toContainText('Reload it before printing, downloading or sharing.');
  }
  await expect(desk.locator('iframe')).toHaveCount(0);
  await expect(page.locator('#test-share-result')).toBeEmpty();
  expect(downloads).toEqual([]);
  await page.getByRole('button',{name:'Load verified receipt'}).click();
  await desk.getByRole('button',{name:'Preview paid receipt',exact:true}).click();
  const preview=desk.frameLocator('iframe');
  await expect(preview.getByText('Order order-example',{exact:true})).toBeVisible();
  const filePending=page.waitForEvent('download');
  await desk.getByRole('button',{name:'Download original receipt',exact:true}).click();
  const file=await filePending,parts:Buffer[]=[];
  for await(const part of await file.createReadStream())parts.push(Buffer.from(part));
  expect(file.suggestedFilename()).toBe('receipt-receipt-example.txt');
  const bytes=Buffer.concat(parts).toString('utf8');
  expect(bytes).toContain('Paid 2026-12-20 11:00:00.000 UTC');
  expect(bytes).not.toContain('internal-should-not-export');
  await desk.getByRole('button',{name:'Share original receipt',exact:true}).click();
  await expect.poll(()=>page.locator('#test-share-result').textContent()).toBe(bytes);
});
