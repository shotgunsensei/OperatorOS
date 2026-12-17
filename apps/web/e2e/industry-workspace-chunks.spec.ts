import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
const workspaces=['ChurchOperations','ConstructionOperations','ConsignmentOperations','FoodTruckOperations','PropertyPrivateCases','PetServiceOperations'];
test('the industry shell loads only the selected business desk',async()=>{
  const output=await build({absWorkingDir:web,entryPoints:['src/components/industry/IndustryExperience.tsx'],bundle:true,write:false,
    metafile:true,splitting:true,outdir:'out/industry-workspace-chunks',format:'esm',platform:'browser',jsx:'automatic',
    alias:{'@':resolve(web,'src')},loader:{'.css':'empty','.woff':'dataurl','.woff2':'dataurl'},
    define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},minify:true});
  const files=Object.entries(output.metafile.outputs);
  const shell=files.find(([,meta])=>meta.entryPoint==='src/components/industry/IndustryExperience.tsx');
  expect(shell).toBeDefined();
  const lazyComponents=files.filter(([,meta])=>workspaces.some(name=>meta.entryPoint==='src/components/industry/'+name+'.tsx'));
  expect(lazyComponents.map(([,meta])=>meta.entryPoint).sort())
    .toEqual(workspaces.map(name=>'src/components/industry/'+name+'.tsx').sort());
  const ownImports=new Set(shell?.[1].imports.filter(item=>item.kind==='dynamic-import').map(item=>item.path));
  expect(lazyComponents.every(([name])=>ownImports.has(name))).toBe(true);
  expect(Object.keys(shell?.[1].inputs??{}).filter(name=>workspaces.some(desk=>name.endsWith('/'+desk+'.tsx')))).toEqual([]);
  const seen=new Set<string>();
  const loaded=(name:string):number=>{
    if(seen.has(name))return 0;
    const item=output.metafile.outputs[name];
    if(!item)return 0;
    seen.add(name);
    return item.bytes+item.imports.filter(part=>part.kind==='import-statement'&&!part.external)
      .reduce((bytes,part)=>bytes+loaded(part.path),0);
  };
  expect(loaded(shell![0])).toBeLessThanOrEqual(150_000);
});
