import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';

test('private repair proof requires explicit upload and confirms the same file after a lost reply',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42094';
  const tenant='permit-private-correction-fixture',correction='10000000-0000-4000-8000-000000000001',id='20000000-0000-4000-8000-000000000002';
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQiFn2HwAD5AIigjVZHAAAAABJRU5ErkJggg==','base64');
  const sha256=createHash('sha256').update(png).digest('hex');
  const url='/api/modules/permit-warranty/projects/site-a/inspection-corrections/'+correction+'/private-files';
  const fixture=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
    import {ConstructionPrivateCorrectionUpload,ConstructionPrivateCorrectionDownload} from './src/components/industry/ConstructionPrivateCorrectionProof';
    const tenant=${JSON.stringify(tenant)},correction=${JSON.stringify(correction)},base=${JSON.stringify(url)};
    localStorage.setItem('activeTenantId',tenant);
    const api=async(path,init)=>{const res=await fetch(base.slice(0,-('/'+correction+'/private-files').length)+path,
      {...init,credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'}});
      if(!res.ok)throw new Error('Failed');return res.json();};
    function Worksheet(){
      const [choice,choose]=useState({selected:false});
      const [review,setReview]=useState(false);
      return review&&choice.clean?<ConstructionPrivateCorrectionDownload tenantId={tenant} projectId="site-a"
        correctionId={correction} version={2} file={choice.clean} disabled={false}/>:<>
        <ConstructionPrivateCorrectionUpload tenantId={tenant} correctionId={correction} version={1}
          disabled={false} api={api} onChoice={choose}/>
        <button type="button" disabled={choice.selected&&!choice.clean} onClick={()=>setReview(true)}>Preview manager download</button>
      </>;
    }
    createRoot(document.getElementById('root')!).render(<Worksheet/>);
  `},bundle:true,write:false,outfile:'permit-private-proof.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src')}});
  const uploads:unknown[]=[],reads:string[]=[];
  let wrongDownload=true,scanReads=0;
  await page.route('**/*',async route=>{
    const request=route.request(),u=new URL(request.url());
    if(u.origin!==origin)return route.abort();
    if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><main id="root"></main>'});
    expect(request.headers()['x-tenant-id']).toBe(tenant);
    const pending={id,sha256,correctionVersion:1,attachmentVersion:1,mimeType:'image/png',sizeBytes:png.length,scanStatus:'pending'};
    if(u.pathname===url&&request.method()==='POST'){
      const data=request.postDataJSON();
      expect(data).toEqual({requestId:expect.stringMatching(/^[a-f0-9-]{36}$/),expectedVersion:1,sha256,
        mimeType:'image/png',contentBase64:png.toString('base64')});
      uploads.push(data);
      expect(uploads).toHaveLength(1);
      return route.abort('connectionreset');
    }
    expect(request.method()).toBe('GET');
    if(u.pathname===url){expect(u.searchParams.get('revision')).toBe('1');reads.push('staged-index');return route.fulfill({json:{files:uploads.length===0?[]:scanReads>=3?[{...pending,attachmentVersion:2,scanStatus:'clean'}]:[pending]}});}
    expect(u.searchParams.get('sha256')).toBe(sha256);
    reads.push(u.pathname);
    if(u.pathname===url+'/'+id+'/status'){
      expect(u.searchParams.get('revision')).toBe('1');
      const clean={...pending,attachmentVersion:2,scanStatus:'clean'};
      scanReads++;
      return route.fulfill({json:{file:scanReads===1?{...pending,id:'30000000-0000-4000-8000-000000000003'}:scanReads===2?pending:clean}});
    }
    expect(u.pathname).toBe(url+'/'+id+'/download');
    expect(u.searchParams.get('revision')).toBe('2');
    return route.fulfill({contentType:'image/png',body:wrongDownload?Buffer.from('Not the selected bytes.'):png});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:fixture.outputFiles[0].text});
  const input=page.getByLabel('Choose a private repair file'),status=page.getByRole('status');
  const upload=page.getByRole('button',{name:'Upload selected file privately'});
  const review=page.getByRole('button',{name:'Preview manager download'});
  await input.setInputFiles({name:'never-send-this-name.png',mimeType:'image/png',buffer:png});
  await expect(status).toHaveText('Checked on this device. Nothing has been uploaded.');
  expect(uploads).toEqual([]);
  await expect(review).toBeDisabled();
  await upload.click();
  // One automatic read-only exact-index check recovers the ambiguous POST.
  // The worker still selects the returned file; no bytes are posted twice.
  await expect(status).toContainText('already staged');
  await expect(page.getByText(/continuing without the file does not delete the stored copy/)).toBeVisible();
  await expect(upload).toHaveCount(0);
  expect(uploads).toHaveLength(1);
  await expect(review).toBeDisabled();
  const useSaved=page.getByRole('button',{name:'Use saved file '+id.slice(-8)});
  await useSaved.click();
  await expect(status).toContainText('could not be confirmed');
  await expect(review).toBeDisabled();
  await useSaved.click();
  await expect(status).toContainText('Waiting for the file scan');
  const check=page.getByRole('button',{name:'Check scan status'});
  await check.click();
  await expect(status).toContainText('File scan passed');
  expect(uploads).toHaveLength(1);
  await page.reload();await page.addScriptTag({content:fixture.outputFiles[0].text});
  await page.getByRole('button',{name:'Find my saved private files'}).click();
  await page.getByRole('button',{name:'Use saved file '+id.slice(-8)}).click();
  await expect(status).toContainText('File scan passed');
  expect(uploads).toHaveLength(1);
  await review.click();
  const save=page.getByRole('button',{name:'Download submitted private proof'});
  await save.click();
  await expect(status).toContainText('current file could not be verified');
  wrongDownload=false;
  const [download]=await Promise.all([page.waitForEvent('download'),save.click()]);
  expect(download.suggestedFilename()).toBe('inspection-proof.png');
  expect(await download.failure()).toBeNull();
  await expect(status).toContainText('Verified file sent');
  expect(reads).toEqual(['staged-index','staged-index',url+'/'+id+'/status',url+'/'+id+'/status',url+'/'+id+'/status','staged-index',url+'/'+id+'/status',url+'/'+id+'/download',url+'/'+id+'/download']);
});

test('manager marks verified private image locally and rechecks exact authorization before derivative export',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42095',tenant='permit-private-markup-fixture',correction='10000000-0000-4000-8000-000000000001',id='20000000-0000-4000-8000-000000000002';
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQiFn2HwAD5AIigjVZHAAAAABJRU5ErkJggg==','base64'),sha256=createHash('sha256').update(png).digest('hex');
 const base='/api/modules/permit-warranty/projects/site-a/inspection-corrections/'+correction+'/private-files/'+id;
 const fixture=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
  import {createRoot} from 'react-dom/client';import {ConstructionPrivateCorrectionDownload} from './src/components/industry/ConstructionPrivateCorrectionProof';
  localStorage.setItem('activeTenantId','${tenant}');
  createRoot(document.getElementById('root')!).render(<ConstructionPrivateCorrectionDownload tenantId="${tenant}" projectId="site-a" correctionId="${correction}" version={2} file={{id:'${id}',sha256:'${sha256}',attachmentVersion:2}} disabled={false}/>);
 `},bundle:true,write:false,outfile:'permit-private-markup.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
 let statusReads=0,byteReads=0,denied=false;
 await page.route('**/*',async route=>{
  const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();
  if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
  expect(r.method()).toBe('GET');expect(r.headers()['x-tenant-id']).toBe(tenant);expect(u.searchParams.get('revision')).toBe('2');expect(u.searchParams.get('sha256')).toBe(sha256);
  const headers={'cache-control':'private, no-store','x-content-type-options':'nosniff'};
  if(u.pathname===base+'/status'){statusReads++;return denied?route.fulfill({status:403,headers,json:{error:'Current access withdrawn'}}):route.fulfill({headers,json:{file:{id,sha256,correctionVersion:2,attachmentVersion:2,mimeType:'image/png',sizeBytes:png.length,scanStatus:'clean'}}});}
  if(u.pathname===base+'/download'){byteReads++;return route.fulfill({headers,contentType:'image/png',body:png});}
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:fixture.outputFiles[0].text});
 await page.getByRole('button',{name:'Review submitted private proof'}).click();
 await page.getByRole('button',{name:'Mark up this reviewed image'}).click();
 const markup=page.getByRole('region',{name:'Private local image annotation'});
 await markup.getByLabel('Marker horizontal position (%)').fill('35');await markup.getByLabel('Marker vertical position (%)').fill('60');
 await markup.getByLabel('Actual marker observation').fill('Synthetic observed location');
 await markup.getByRole('button',{name:'Add numbered observation'}).click();
 await expect(markup).toContainText('Synthetic observed location');
 const [download]=await Promise.all([page.waitForEvent('download'),markup.getByRole('button',{name:'Download local annotated copy'}).click()]);
 expect(download.suggestedFilename()).toBe('inspection-proof-local-annotated-copy.png');
 const stream=await download.createReadStream();expect(stream).toBeTruthy();const chunks:Buffer[]=[];for await(const chunk of stream!)chunks.push(Buffer.from(chunk));const bytes=Buffer.concat(chunks);
 expect(bytes.subarray(0,8)).toEqual(png.subarray(0,8));expect(createHash('sha256').update(bytes).digest('hex')).not.toBe(sha256);
 await expect(markup.getByRole('status')).toContainText('Original evidence and server records remain unchanged.');
 expect(statusReads).toBe(3);expect(byteReads).toBe(1);
 denied=true;
 await markup.getByRole('button',{name:'Download local annotated copy'}).click();
 await expect(page.getByRole('status')).toContainText('Current access could not be verified. Annotated copy was not saved.');
 await expect(markup).toHaveCount(0);expect(statusReads).toBe(4);expect(byteReads).toBe(1);
});
