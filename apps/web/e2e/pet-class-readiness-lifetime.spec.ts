import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

test('390px Pet class readiness and trainer staffing drop old checks while the roster reloads',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
 const origin='http://127.0.0.1:42627',tenant='synthetic-roster-lifetime';
 const bundle=await(req('esbuild') as typeof import('esbuild')).build({
  stdin:{resolveDir:web,loader:'tsx',contents:`
    import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
    import {PetClassReadiness} from './src/components/industry/PetClassReadiness';
    import {PetClassStaffing} from './src/components/industry/PetClassStaffing';
    localStorage.setItem('activeTenantId','${tenant}');
    function Fixture(){
      const [ready,setReady]=useState(true);
      return <><button onClick={()=>setReady(false)}>Start roster reload</button>
        <button onClick={()=>setReady(true)}>Finish roster reload</button>
        <PetClassReadiness classId="fixture-class" version={2} tenantId="${tenant}" ready={ready}
          expectedTime={{date:'2026-12-23',localTime:'09:00',timeZone:'America/New_York'}}/>
        <PetClassStaffing tenantId="${tenant}" ready={ready} qualified={[{id:'trainer-a',tenantId:'${tenant}',title:'Qualified trainer',version:1} as any]}
          session={{id:'fixture-class',version:2,data:{date:'2026-12-23',startTime:'09:00',timeZone:'America/New_York'}} as any}/></>;
    }
    createRoot(document.getElementById('root')).render(<Fixture/>);
  `},bundle:true,write:false,outfile:'pet-class-readiness-lifetime.js',platform:'browser',format:'iife',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))},
 });
 let checks=0,staffingReads=0;const writes:string[]=[];
 await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.origin!==origin)return route.abort();
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
   if(request.method()!=='GET'){writes.push(url.pathname);return route.abort();}
   if(url.pathname.endsWith('/industry-operations/class-staffing')){
     expect(request.headers()['x-tenant-id']).toBe(tenant);
     expect(Object.fromEntries(url.searchParams)).toEqual({classId:'fixture-class',classVersion:'2'});
     staffingReads++;
     const confirmed=staffingReads===1;
     return route.fulfill({json:{classId:'fixture-class',classVersion:2,state:confirmed?'confirmed':'unconfirmed',
       localDate:'2026-12-23',localTime:'09:00',timeZone:'America/New_York',
       staffingId:confirmed?'staff-a':null,qualificationId:confirmed?'trainer-a':null}});
   }
   if(!url.pathname.endsWith('/industry-operations/class-readiness'))return route.abort();
   expect(request.headers()['x-tenant-id']).toBe(tenant);
   expect(Object.fromEntries(url.searchParams)).toEqual({classId:'fixture-class',expectedVersion:'2'});
   checks++;
   return route.fulfill({json:{state:'checked',classId:'fixture-class',version:2,
     time:{date:'2026-12-23',localTime:'09:00',timeZone:'America/New_York'},
     entries:[{pet:checks===1?'Old result pet':'Fresh result pet',reservationId:'seat-a',reservationVersion:2,verdict:'checks_passed',reasons:[]}] }});
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);
 await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
 const check=page.getByRole('button',{name:'Check reserved roster',exact:true});
 await check.click();
 await expect(page.getByText('Old result pet · Recorded checks passed',{exact:true})).toBeVisible();
 const staffing=page.getByRole('region',{name:'Class trainer staffing'});
 const checkStaffing=staffing.getByRole('button',{name:'Check trainer staffing',exact:true});
 await checkStaffing.click();
 await expect(staffing.getByText('Trainer confirmed for the recorded schedule. Qualified trainer.')).toBeVisible();
 await expect(staffing.getByRole('button',{name:'Release trainer staffing'})).toBeVisible();
 await page.getByRole('button',{name:'Start roster reload'}).click();
 await expect(page.getByText('Reload the current roster before checking readiness.')).toBeVisible();
 await expect(page.getByText(/Old result pet/)).toHaveCount(0);
 await expect(check).toHaveCount(0);
 await expect(staffing.getByText(/Trainer confirmed for the recorded schedule/)).toHaveCount(0);
 await expect(staffing.getByRole('button',{name:'Release trainer staffing'})).toHaveCount(0);
 await page.getByRole('button',{name:'Finish roster reload'}).click();
 await expect(check).toBeEnabled();
 await expect(page.getByText(/Old result pet/)).toHaveCount(0);
 await expect(checkStaffing).toBeEnabled();
 await expect(staffing.getByText(/Trainer confirmed for the recorded schedule/)).toHaveCount(0);
 expect(staffingReads).toBe(1);
 await checkStaffing.click();
 await expect(staffing.getByText('No trainer confirmed.',{exact:true})).toBeVisible();
 expect(staffingReads).toBe(2);
 expect(checks).toBe(1);
 await check.click();
 await expect(page.getByText('Fresh result pet · Recorded checks passed',{exact:true})).toBeVisible();
 expect(checks).toBe(2);
 expect(writes).toEqual([]);
});
