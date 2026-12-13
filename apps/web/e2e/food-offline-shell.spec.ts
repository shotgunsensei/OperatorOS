import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { once } from 'node:events';

const scope='/food-register-offline/';
const names=new Map([['index.html','text/html'],['register.css','text/css'],['register.js','text/javascript'],['pilot.js','text/javascript'],['sw.js','text/javascript']]);
const assets=resolve(import.meta.dirname,'../public/food-register-offline');
let server:ReturnType<typeof createServer>;
let origin:string;
let corrupt=false;
test.beforeAll(async()=>{
  server=createServer(async(req,res)=>{
    const path=req.url??'';
    if(path==='/api/private-probe'){
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end('{"private":true}');return;
    }
    const name=path.startsWith(scope)?path.slice(scope.length):'';
    const type=names.get(name);
    if(!type){res.statusCode=404;res.end();return;}
    try{
      const body=await readFile(resolve(assets,name));
      res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store'});
      res.end(corrupt&&name==='register.css'?Buffer.concat([body,Buffer.from('/* corrupt */')]):body);
    }catch{res.statusCode=404;res.end();}
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
});
test.afterAll(async()=>{if(server?.listening)await new Promise<void>(resolveClose=>server.close(()=>resolveClose()));});

test('only the verified shell starts offline after closing its tab',async({context,page,browser})=>{
  const fresh=await browser.newContext({serviceWorkers:'allow'});
  try{
    await fresh.setOffline(true);
    await expect((await fresh.newPage()).goto(origin+scope+'index.html')).rejects.toThrow(/ERR_INTERNET_DISCONNECTED/);
  } finally {await fresh.close();}
  await page.goto(origin+scope+'index.html');
  await expect(page.getByRole('status')).toHaveText('Offline screen verified');
  await expect(page.getByText('Real cash entry is not enabled on this screen.')).toBeVisible();
  expect(await page.evaluate(async()=>{
    const result=await fetch('/api/private-probe',{credentials:'same-origin'});
    const keys=(await Promise.all((await caches.keys()).map(async key=>(await (await caches.open(key)).keys())
      .map(request=>new URL(request.url).pathname)))).flat().sort();
    return {probe:await result.json(),keys,controller:navigator.serviceWorker.controller?.scriptURL};
  })).toEqual({probe:{private:true},keys:['index.html','pilot.js','register.css','register.js'].map(name=>scope+name),controller:origin+scope+'sw.js'});
  await page.close();
  await context.setOffline(true);
  const reopened=await context.newPage();
  await reopened.goto(origin+scope+'index.html');
  await expect(reopened.getByRole('status')).toHaveText('Offline screen verified');
  await expect(reopened.evaluate(()=>fetch('/api/private-probe'))).rejects.toThrow(/fetch/i);
  await expect(reopened.goto(origin+scope+'index.html?unexpected=1')).rejects.toThrow(/ERR_INTERNET_DISCONNECTED/);
});

test('a bad asset never creates a usable offline shell',async({page,context})=>{
  corrupt=true;
  try {
    await page.goto(origin+scope+'index.html');
    await expect(page.getByRole('status')).toHaveText('Offline screen not prepared');
    expect(await page.evaluate(async()=>{
      return {controlled:!!navigator.serviceWorker.controller,keys:await caches.keys()};
    })).toEqual({controlled:false,keys:[]});
    await context.setOffline(true);
    await expect((await context.newPage()).goto(origin+scope+'index.html')).rejects.toThrow(/ERR_INTERNET_DISCONNECTED/);
  } finally {corrupt=false;}
});

test('cache eviction removes readiness even while the correct worker controls the tab',async({page,context})=>{
  await page.goto(origin+scope+'index.html');
  await expect(page.getByRole('status')).toHaveText('Offline screen verified');
  expect(await page.evaluate(async({origin,scope})=>{
    const [name]=await caches.keys();
    return (await caches.open(name)).delete(origin+scope+'register.css');
  },{origin,scope})).toBe(true);
  await context.setOffline(true);
  await expect(page.getByRole('status')).toHaveText('Offline screen not prepared');
  expect(await page.evaluate(()=>navigator.serviceWorker.controller!==null)).toBe(true);
});
