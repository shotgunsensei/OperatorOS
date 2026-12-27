import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),origin='https://food-catering.invalid';
test.use({hasTouch:true});
test('signed manager previews, downloads and prints exact approved catering document at phone and desktop widths',async({page,context})=>{
  test.setTimeout(90_000);
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';import Catering from './src/components/industry/FoodTruckCatering';
    import {setActiveTenantId} from '@/lib/auth';const tenant=document.documentElement.dataset.tenant;setActiveTenantId(tenant);
    createRoot(document.getElementById('root')).render(<Catering tenant={tenant}/>);
  `},bundle:true,write:false,outfile:'catering-document.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
  const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-catering-document-browser.ts'],{
    cwd:resolve(web,'../api'),env:process.env,stdio:['ignore','pipe','pipe','ipc']});
  try{
    const fixture=await new Promise<{url:string;tenant:string;session:string;cookieName:string;inquiry:string;quote:string;serviceAt:string;approvedAt:string}>((ready,reject)=>{
      const stdout=createInterface({input:server.stdout!});let errors='';server.stderr?.on('data',data=>{errors+=String(data);});
      server.once('error',reject);server.once('exit',code=>reject(new Error('Fixture exited '+code+': '+errors.slice(-1500))));
      stdout.on('line',line=>{if(line.startsWith('catering-document-ready '))ready(JSON.parse(line.slice('catering-document-ready '.length)));});
    });
    expect(new URL(fixture.url).hostname).toBe('127.0.0.1');
    await context.addCookies([{name:fixture.cookieName,value:fixture.session,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);
    const path='/api/modules/food-truck-ops/register/catering';let reads=0,listReads=0,wrong:'id'|'price'|'transport'|null=null;
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-tenant="${fixture.tenant}"><meta name="viewport" content="width=device-width"><body style="margin:10px;background:#17202a;color:#fff;font:16px system-ui"><div id="root"></div></body></html>`});
      expect(req.method()).toBe('GET');expect(req.headers()['x-tenant-id']).toBe(fixture.tenant);
      expect([path,path+'/'+fixture.inquiry]).toContain(url.pathname);
      const res=await route.fetch({url:fixture.url+url.pathname.replace(/^\/api\//,'/v1/')+url.search,maxRedirects:0});expect(res.status()).toBe(200);
      if(url.pathname===path){listReads++;return route.fulfill({response:res});}
      reads++;
      if(wrong){const altered=wrong;wrong=null;if(altered==='transport')return route.abort();const wire=await res.json();
        if(altered==='id')wire.quote.requestId='00000000-0000-4000-8000-000000000001';
        else {wire.quote.lines[0].unitCents++;wire.quote.subtotalCents+=wire.quote.lines[0].quantity;}
        return route.fulfill({response:res,json:wire});}
      return route.fulfill({response:res});
    });
    await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.getByRole('button',{name:'Load inquiries'}).tap();await page.getByRole('button',{name:/SYN-QUOTE-17.*Approved quote/}).tap();
    const desk=page.getByRole('region',{name:'Approved quote document'}),preview=desk.getByRole('button',{name:'Preview itemized quote'}),download=desk.getByRole('button',{name:'Download quote document'});
    expect(listReads).toBe(1);await expect(desk).toBeVisible();expect(reads).toBe(1);
    await preview.tap();const iframe=desk.locator('iframe'),doc=desk.frameLocator('iframe');
    await expect(doc.getByRole('heading',{name:'Catering quote',exact:true})).toBeVisible();expect(reads).toBe(2);
    await expect(doc.getByText('SYN-QUOTE-17',{exact:true})).toBeVisible();await expect(doc.getByText('Requested service',{exact:true})).toBeVisible();
    await expect(doc.getByText(fixture.serviceAt.slice(0,16).replace('T',' ')+' UTC',{exact:true})).toBeVisible();
    await expect(doc.getByText(fixture.approvedAt.slice(0,16).replace('T',' ')+' UTC',{exact:true})).toBeVisible();
    await expect(doc.getByText(/Immutable approved quote ID:/)).toContainText(fixture.quote);
    await expect(doc.getByRole('row').filter({hasText:'Soup & bread'})).toContainText('$150.00');
    await expect(doc.getByRole('row').filter({hasText:'<script>Tea</script>'})).toContainText('$15.00');
    await expect(doc.getByRole('row').filter({hasText:'Included labels'})).toContainText('$0.00');
    await expect(doc.getByText('$165.00',{exact:true})).toBeVisible();await expect(doc.locator('script')).toHaveCount(0);
    await expect(doc.getByText(/Expiration date: not recorded/)).toBeVisible();await expect(doc.getByText(/No final amount due is stated/)).toBeVisible();
    await expect(doc.locator('body')).not.toContainText(/Hot prep|Cold prep|Packing|approvedBy|createdBy|prepDueAt/);
    expect(await iframe.evaluate(frame=>{const doc=(frame as HTMLIFrameElement).contentDocument!;return doc.documentElement.scrollWidth-doc.documentElement.clientWidth;})).toBeLessThanOrEqual(1);
    await iframe.screenshot({path:test.info().outputPath('approved-catering-quote-390.png')});
    const html=await iframe.getAttribute('srcdoc');const downloading=page.waitForEvent('download');await download.tap();const file=await downloading;
    expect(file.suggestedFilename()).toBe('catering-quote-SYN-QUOTE-17.html');const chunks:Buffer[]=[];for await(const chunk of await file.createReadStream())chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks).toString('utf8')).toBe(html);expect(reads).toBe(3);
    await iframe.evaluate(el=>{const win=(el as HTMLIFrameElement).contentWindow!;win.print=()=>{(el as HTMLElement).dataset.printed='yes';};});
    await desk.getByRole('button',{name:'Print / Save as PDF'}).tap();await expect(iframe).toHaveAttribute('data-printed','yes');expect(reads).toBe(4);
    let extraDownloads=0;page.on('download',()=>extraDownloads++);
    wrong='price';await download.tap();await expect(desk.getByRole('alert')).toContainText('exact approved quote could not be verified');await expect(iframe).toHaveCount(0);expect(extraDownloads).toBe(0);
    wrong='id';await preview.tap();await expect(desk.getByRole('alert')).toBeVisible();await expect(iframe).toHaveCount(0);
    await page.setViewportSize({width:1280,height:900});await preview.click();await expect(doc.getByText('$165.00',{exact:true})).toBeVisible();
    expect(await iframe.evaluate(frame=>{const doc=(frame as HTMLIFrameElement).contentDocument!;return doc.documentElement.scrollWidth-doc.documentElement.clientWidth;})).toBeLessThanOrEqual(1);
    await iframe.screenshot({path:test.info().outputPath('approved-catering-quote-desktop.png')});
    wrong='transport';await desk.getByRole('button',{name:'Print / Save as PDF'}).click();await expect(desk.getByRole('alert')).toBeVisible();await expect(iframe).toHaveCount(0);
    expect(reads).toBe(8);expect(extraDownloads).toBe(0);
    const verified=once(server,'message');server.send('verify');expect((await verified)[0]).toEqual({verified:true});
  }finally{
    if(server.exitCode===null){const exit=once(server,'exit');if(server.connected)server.send('shutdown');
      let timer:ReturnType<typeof setTimeout>|undefined;const grace=await Promise.race([exit.then(()=>true),new Promise<boolean>(resolveTimer=>{timer=setTimeout(()=>resolveTimer(false),8000);})]);
      if(timer)clearTimeout(timer);if(!grace){server.kill('SIGTERM');await exit;}}
  }
});
