import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px Permit milestone preview reconciles exact cents without sending or saving',async({page})=>{
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
  import {createRoot} from 'react-dom/client';
  import {ConstructionMilestonePreview} from './src/components/industry/ConstructionMilestonePreview';
  createRoot(document.getElementById('root')).render(<ConstructionMilestonePreview estimateVersion={3}/>);
 `},bundle:true,write:false,outfile:'permit-milestone.js',format:'iife',platform:'browser',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const requests:string[]=[];
 await page.route('**/*',route=>{requests.push(route.request().method());return route.abort();});
 await page.setViewportSize({width:390,height:844});
 await page.setContent('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>');
 await page.addScriptTag({content:built.outputFiles[0].text});
 const desk=page.getByLabel('Private milestone billing preview');
 await desk.getByText('Preview milestone billing',{exact:true}).click();
 await expect(desk.getByText(/accepted estimate v3/)).toBeVisible();
 await desk.getByLabel('Documented contract amount (USD)').fill('100.01');
 await desk.getByLabel('Cumulative approved progress (%)').fill('50');
 const prior=desk.getByLabel('Already invoiced on the same basis (USD)');
 const compare=desk.getByRole('button',{name:'Compare milestone amounts'});
 await prior.fill('50.02');await compare.click();
 await expect(desk.getByRole('alert')).toContainText('already invoiced amount exceeds');
 await expect(desk.getByRole('status')).toHaveCount(0);
 await prior.fill('50.00');await compare.click();
 await expect(desk.getByRole('status').getByText('$0.01',{exact:true})).toBeVisible();
 await prior.fill('50.01');
 await expect(desk.getByRole('status')).toHaveCount(0);
 await compare.click();
 await expect(desk.getByRole('status')).toContainText('No additional amount');
 await desk.getByRole('button',{name:'Clear milestone preview'}).click();
 await expect(prior).toHaveValue('');
 await expect(desk.getByRole('status')).toHaveCount(0);
 expect(requests).toEqual([]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
