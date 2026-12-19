import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));

for(const receipt of ['exact','wrong-base'] as const)test('390px Permit change preview and draft receipt: '+receipt,async({page})=>{
  const bundle=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {ConstructionChangeOrderPlanner} from './src/components/industry/ConstructionChangeOrderPlanner';
    const project={id:'job',tenantId:'tenant'};
    const estimate={id:'baseline',tenantId:'tenant',title:'Accepted roof estimate',kind:'job_estimate',status:'accepted',
      data:{projectId:'job',laborCents:'80000',materialCents:'35000',allowanceCents:'5000'}};
    window.writes=[];
    createRoot(document.getElementById('root')).render(<ConstructionChangeOrderPlanner project={project}
      records={[estimate]} enabled working={false} create={async (draft,verify)=>{
        window.writes.push(draft);
        const saved={...draft,id:'proposal',tenantId:'tenant',version:1,data:{...draft.data,estimateId:'${receipt==='exact'?'baseline':'other'}'}};
        if(verify&&!verify(saved))throw new Error('The exact saved record could not be verified.');
        return saved;
      }} update={async()=>{}}/>);
  `},bundle:true,write:false,outfile:'permit-change-proposal.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  await page.setViewportSize({width:390,height:844});
  await page.setContent('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const region=page.getByRole('region',{name:'Change-order planning'});
  const save=region.getByRole('button',{name:'Save internal proposal draft'});
  await expect(save).toBeDisabled({timeout:2000});
  await region.getByLabel('Accepted estimate').selectOption('baseline');
  await region.getByLabel('Proposal title').fill('Remove unused materials');
  await region.getByLabel('Scope change').fill('Return unused material');
  await region.getByLabel('Reason for change').fill('Approved reuse of existing stock');
  await region.getByLabel(/Cost change in USD/).fill('-1200.00');
  await expect(region.getByText('The proposed total must be between $0.01 and $9,999,999.99.')).toBeVisible();
  await expect(save).toBeDisabled();
  await region.getByLabel(/Cost change in USD/).fill('-125.50');
  await region.getByLabel(/Schedule impact/).fill('-2');
  const preview=region.getByRole('region',{name:'Unsaved change-order preview'});
  await expect(preview.getByText('Accepted estimate: $1,200.00')).toBeVisible();
  await expect(preview.getByText('Proposed total: $1,074.50')).toBeVisible();
  await expect(preview.getByText('Schedule impact: 2 days earlier')).toBeVisible();
  expect(await page.evaluate(()=>Reflect.get(window,'writes'))).toEqual([]);
  await save.click();
  await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'writes'))).toEqual([{
    kind:'change_order_plan',status:'draft',title:'Remove unused materials',data:{
      estimateId:'baseline',scope:'Return unused material',reason:'Approved reuse of existing stock',
      costDeltaCents:'-12550',scheduleDeltaDays:'-2',
    },
  }]);
  if(receipt==='exact')await expect(preview).toHaveCount(0);
  else {
    await expect(region.getByRole('alert')).toContainText('The exact saved record could not be verified.',{timeout:2200});
    await expect(preview.getByText('Proposed total: $1,074.50')).toBeVisible();
    await expect(region.getByLabel('Scope change')).toHaveValue('Return unused material');
  }
});
