// Read-only verification of the exact owner-facing visit that was reviewed.
// The caller must still enforce current signed identity and tenant selection.
// Never substitute another same-name pet, household, or visit on refreshed data.
type Scalar = string | number | boolean | null;
type RecordRow = {id:string;tenantId:string;kind:string;title:string;status:string;version:number;data:Record<string,Scalar>};
type Page = {records:RecordRow[];nextCursor:string|null;capabilities?:{manager:boolean}};
type Scope = {visit:RecordRow;pet:RecordRow;household:RecordRow;manager:boolean;tenantId:string};
const isData = (data:unknown):data is Record<string,Scalar> => !!data&&typeof data==='object'&&!Array.isArray(data) &&
  Object.values(data).every(v=>v===null||typeof v==='string'||typeof v==='boolean'||(typeof v==='number'&&Number.isFinite(v)));
const exact = (a:RecordRow,b:RecordRow) => a.id===b.id&&a.tenantId===b.tenantId&&a.kind===b.kind&&
  a.status===b.status&&a.version===b.version&&a.title===b.title&&isData(a.data)&&isData(b.data)&&
  Object.keys(a.data).length===Object.keys(b.data).length&&
  Object.keys(a.data).every(key=>Object.hasOwn(b.data,key)&&a.data[key]===b.data[key]);
export async function verifiesPetOwnerReport(scope:Scope,read:(after?:string)=>Promise<Page>,current:()=>boolean):Promise<boolean>{
  const {visit,pet,household,manager,tenantId}=scope;
  const expected=[visit,pet,household];
  if(!current()||!tenantId||new Set(expected.map(row=>row.id)).size!==3||
    expected.some(row=>row.tenantId!==tenantId||!row.id||!Number.isSafeInteger(row.version)||row.version<1||!isData(row.data))||
    visit.kind!=='service_booking'||visit.status!=='completed'||pet.kind!=='pet_profile'||household.kind!=='household'||
    visit.data.petId!==pet.id||pet.data.householdId!==household.id)return false;
  const targets=new Map(expected.map(row=>[row.id,row]));
  const found=new Set<string>(),cursors=new Set<string>();
  let after:string|undefined;
  do{
    const page=await read(after);
    if(!current()||!Array.isArray(page?.records)||page.capabilities?.manager!==manager)return false;
    for(const row of page.records){
      if(!row||typeof row.id!=='string'||!row.id||row.tenantId!==tenantId)return false;
      const original=targets.get(row.id);
      if(original){
        if(found.has(row.id)||!exact(original,row))return false;
        found.add(row.id);
      }
    }
    if(page.nextCursor===null)after=undefined;
    else{
      if(typeof page.nextCursor!=='string'||!page.nextCursor.trim()||cursors.has(page.nextCursor))return false;
      cursors.add(page.nextCursor);after=page.nextCursor;
    }
  }while(after);
  return current()&&found.size===targets.size;
}
