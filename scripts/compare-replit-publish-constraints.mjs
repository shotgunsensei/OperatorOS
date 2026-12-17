import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const names=[
 ['pulsedesk_departments','pulsedesk_departments_name_check'],
 ['pulsedesk_requests','pulsedesk_requests_summary_check'],
 ['callcommand_tenant_runtime_settings','callcommand_runtime_lease_check'],
 ['callcommand_number_billing_entitlements','callcommand_number_billing_quantity_check'],
 ['techdeck_resolution_raw_exports','tdri_raw_exports_size_ck'],
];
const keys=names.map(pair=>pair.join('.'));
const changedFields=['definition','kind','validated','local','noInherit','enforced'];
const shape=['tableName','constraintName','tableExists',...changedFields];
const mapCapture=(capture)=>{
 const invalid=()=>{throw new Error('Invalid or incomplete read-only catalog capture.');};
 if(!capture||capture.format!==1||capture.readOnly!==true||capture.schema!=='public'||
   !Number.isSafeInteger(capture.serverMajor)||capture.serverMajor<10||!Array.isArray(capture.constraints)||capture.constraints.length!==keys.length)invalid();
 const map=new Map();
 for(const row of capture.constraints){
  if(!row||!shape.every(field=>Object.hasOwn(row,field))||typeof row.tableName!=='string'||typeof row.constraintName!=='string'||
    typeof row.tableExists!=='boolean'||typeof row.definition!=='string'&&row.definition!==null||
    typeof row.kind!=='string'&&row.kind!==null||changedFields.slice(2).some(field=>typeof row[field]!=='boolean'&&row[field]!==null))invalid();
  const key=row.tableName+'.'+row.constraintName;
  if(!keys.includes(key)||map.has(key)||(!row.tableExists&&row.definition!==null))invalid();
  map.set(key,row);
 }
 return map;
};
export function comparePublishChecks(production,development){
 const a=mapCapture(production),b=mapCapture(development);
 const sameMajor=production.serverMajor===development.serverMajor;
 const checks=keys.map((check,index)=>{
  const left=a.get(check),right=b.get(check);
  const unavailable=row=>!row.tableExists||row.definition===null||row.kind===null;
  const unverified=row=>row.kind!=='c'||row.validated!==true||row.enforced===false||row.local===null||row.noInherit===null||
    !/^CHECK \(/.test(row.definition);
  const fields=changedFields.filter(field=>left[field]!==right[field]);
  const status=unavailable(left)||unavailable(right)?'missing':unverified(left)||unverified(right)?'unverified':
    !sameMajor?'cross-version-unverified':fields.length?'different':'match';
  return {table:names[index][0],constraint:names[index][1],status,differingFields:fields};
 });
 return {comparison:sameMajor?checks.every(check=>check.status==='match')?'exact-match':'not-established':'cross-version-unverified',
  productionMajor:production.serverMajor,developmentMajor:development.serverMajor,publishAuthorized:false,checks};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  const [, , production,development,...extra]=process.argv;
  if(!production||!development||extra.length)throw new Error('Usage: node scripts/compare-replit-publish-constraints.mjs PROD.json DEV.json');
  const readCapture=(path)=>{
   try{return JSON.parse(readFileSync(path,'utf8'));}catch{throw new Error('Could not read both catalog JSON captures.');}
  };
  const result=comparePublishChecks(readCapture(production),readCapture(development));
  console.log(JSON.stringify(result,null,2));process.exitCode=result.comparison==='exact-match'?0:3;
 }catch(error){console.error(error instanceof Error?error.message:'Could not read catalog captures.');process.exitCode=2;}
}
