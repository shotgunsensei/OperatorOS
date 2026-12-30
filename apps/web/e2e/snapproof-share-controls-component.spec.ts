import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px revokes one exact existing report link and recovers lost response without repeating',async({page})=>{
 const origin='https://private-report.invalid',tenant='test-tenant',jobId='job-a',reportId='11111111-1111-4111-8111-111111111111';
 const linkId='22222222-2222-4222-8222-222222222222',otherId='33333333-3333-4333-8333-333333333333';
 const row={id:linkId,reportId,createdAt:'2027-01-01T10:00:00Z',expiresAt:'2030-01-01T10:00:00Z',revokedAt:null as string|null,allowDownload:true,accessCount:3,lastAccessedAt:'2027-01-01T11:30:00Z'};
 let links=[row,{...row,id:otherId,allowDownload:false,accessCount:0,lastAccessedAt:null as string|null}],deletes=0,posts=0,gets=0;
 const bundle=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {SnapProofShareReview} from './src/components/module-shells/SnapProofShareReview';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<SnapProofShareReview jobId="${jobId}" reportId="${reportId}" canWrite={true} saving={false} bind={()=>()=>true}/>);`},write:false,bundle:true,outfile:'share-review.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);const headers={'cache-control':'private, no-store'};
  if(r.method()==='GET'&&u.pathname==='/api/modules/snapproofos/reports/'+reportId+'/share-links'){gets++;return route.fulfill({headers,json:{shareLinks:links}});}
  if(r.method()==='DELETE'&&u.pathname==='/api/modules/snapproofos/share-links/'+linkId){deletes++;links=links.map(x=>x.id===linkId?{...x,revokedAt:'2027-01-01T12:00:00Z'}:x);return route.abort('failed');}
  if(r.method()==='POST')posts++;
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 const desk=page.getByRole('region',{name:'Existing secure report link controls'});
 await desk.getByRole('button',{name:'Load existing report links'}).click();await expect(desk.getByRole('status')).toContainText('No new link was created');
 const chosen=desk.getByRole('article',{name:'Recorded share '+linkId}),other=desk.getByRole('article',{name:'Recorded share '+otherId});
 await expect(chosen).toContainText('Access events 3');await expect(other).toContainText('View-only permission recorded');
 await chosen.getByRole('button',{name:'Review revocation of this link'}).click();
 const revoke=desk.getByRole('button',{name:'Revoke exact reviewed link'});await expect(revoke).toBeDisabled();
 await desk.getByLabel('I reviewed this exact recorded link and want to revoke its access.').check();await revoke.click();
 await expect(desk.getByRole('status')).toContainText('Exact original link is recorded revoked');
 await expect(chosen).toContainText('Revoked');await expect(other).toContainText('Recorded unrevoked');expect(deletes).toBe(1);expect(posts).toBe(0);expect(gets).toBe(3);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});