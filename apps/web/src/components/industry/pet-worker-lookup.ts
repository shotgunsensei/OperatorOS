import { getActiveTenantId } from '@/lib/auth';

export async function lookupPetWorker(tenantId:string,email:string):Promise<{id:string;name:string|null}>{
  if(getActiveTenantId()!==tenantId)throw new Error('Select this workspace and try again.');
  const response=await fetch('/api/modules/pet-service-manager/industry-operations/worker-lookup',{
    method:'POST',credentials:'include',cache:'no-store',redirect:'error',
    headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},body:JSON.stringify({email}),
  });
  if(getActiveTenantId()!==tenantId)throw new Error('Workspace changed. Refresh before adding a worker.');
  const worker=await response.json().catch(()=>null);
  if(!response.ok||typeof worker?.id!=='string'){
    throw new Error(typeof worker?.error==='string'?worker.error:'Could not confirm an eligible account.');
  }
  return {id:worker.id,name:typeof worker.name==='string'?worker.name:null};
}
