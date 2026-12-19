import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px Pet room report finds the exact crowded window without switching rooms',async({page})=>{
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
  import {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {PetRoomUsageReport} from './src/components/industry/PetRoomUsageReport';
  const date='2027-06-10';
  const room=(id,roomLabel)=>({id,kind:'pet_room',status:'active',data:{roomLabel,capacity:1,turnaroundMinutes:10}});
  const visit=(id,startTime,day=date)=>({id,kind:'service_booking',status:'booked',data:{roomId:'a',date:day,startTime,duration:30}});
  function Fixture(){
    const [remove,setRemove]=useState(false),[invalid,setInvalid]=useState(false);
    const records=[...(remove?[]:[room('a','Blue room')]),room('b','Gold room'),
      visit('one','09:00'),visit('two','09:35'),...(invalid?[visit('bad','09:25','2027-06-32')]:[])];
    return <><button onClick={()=>setInvalid(true)}>Flag unmapped visit</button><button onClick={()=>setRemove(true)}>Remove Blue room</button>
      <PetRoomUsageReport defaultDay={date} store={{records,canManage:true}}/></>;
  }
  createRoot(document.getElementById('root')).render(<Fixture/>);
 `},bundle:true,write:false,outfile:'pet-room-over-capacity.js',format:'iife',platform:'browser',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.setViewportSize({width:390,height:844});
 await page.setContent('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>');
 await page.addScriptTag({content:built.outputFiles[0].text});
 const desk=page.getByLabel('Managed room usage report');
 await desk.getByText('Managed room usage',{exact:true}).click();
 await expect(desk.getByText('Choose an exact managed room.')).toBeVisible();
 const select=desk.getByLabel('Report room');
 await select.selectOption('a');
 await desk.getByText(/2027-06-10 ·/).click();
 const windows=desk.getByRole('list',{name:'Recorded over-capacity windows'});
 await expect(windows).toContainText('09:35–09:40 · Peak 2 of 1 places');
 const timeline=desk.getByRole('figure',{name:'Recorded room load on 2027-06-10'});
 await expect(timeline).toBeVisible();
 await timeline.getByText('Read exact room load intervals',{exact:true}).click();
 const intervals=timeline.getByRole('list',{name:'Exact room load intervals'});
 await expect(intervals).toContainText('09:35–09:40 · 2 of 1 places · Over capacity');
 await expect(intervals).toContainText('10:15–17:00 · 0 of 1 places · No scheduled hold');
 await page.getByRole('button',{name:'Flag unmapped visit'}).click();
 await expect(timeline).toHaveCount(0);
 await expect(windows).toHaveCount(0);
 await expect(desk.getByText(/Exact overcrowding windows are withheld/)).toBeVisible();
 await page.getByRole('button',{name:'Remove Blue room'}).click();
 await expect(desk.getByText(/Choose another room explicitly/)).toBeVisible();
 await expect(desk.getByRole('region',{name:'Room usage evidence'})).toHaveCount(0);
 await select.selectOption('b');
 await expect(desk.getByRole('region',{name:'Room usage evidence'})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
