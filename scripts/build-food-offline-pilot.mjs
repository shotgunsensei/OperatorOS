import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const web=resolve(root,'apps/web');
const assets=resolve(web,'public/food-register-offline');
const worker=resolve(assets,'sw.js');
const result=await build({absWorkingDir:root,
  entryPoints:[resolve(web,'src/components/industry/food-offline-pilot-ui.ts')],
  outfile:resolve(assets,'pilot.js'),bundle:true,minify:true,write:false,format:'iife',
  target:'es2022',platform:'browser',legalComments:'inline',
});
const bundle=result.outputFiles[0].contents;
const names=['index.html','register.css','register.js','pilot.js'];
const original=await readFile(worker,'utf8');
const htmlVersion=(await readFile(resolve(assets,'index.html'),'utf8')).match(/data-register-shell="(\d+)"/)?.[1];
const workerVersion=original.match(/\bconst VERSION = '(\d+)';/)?.[1];
const bridgeVersion=(await readFile(resolve(web,'src/components/industry/food-offline-session.ts'),'utf8')).match(/\bconst version='(\d+)';/)?.[1];
if(!htmlVersion||htmlVersion!==workerVersion||htmlVersion!==bridgeVersion)
  throw new Error('Food Truck offline screen, worker, and journal bridge versions must match.');
let checked=original;
for(const name of names){
  const bytes=name==='pilot.js'?bundle:await readFile(resolve(assets,name));
  const sha=createHash('sha256').update(bytes).digest('hex');
  const escaped=name.replace('.','\\.');
  const escapedRoot="new URL\\('"+escaped+"', ROOT\\)\\.href";
  const pattern=new RegExp('('+escapedRoot+", \\['[^']+', )\\d+, '[a-f0-9]{64}'(\\]\\])");
  if(!pattern.test(checked))throw new Error('No exact pinned Food Truck asset: '+name);
  checked=checked.replace(pattern,(_match,start,end)=>start+bytes.byteLength+", '"+sha+"'"+end);
}
if(checked!==original){
  if(process.argv[2]!=='--refresh-pins')throw new Error('Offline shell pins changed. Refresh explicitly, then verify the offline tests.');
  await writeFile(worker,checked);
}
await writeFile(resolve(assets,'pilot.js'),bundle);
