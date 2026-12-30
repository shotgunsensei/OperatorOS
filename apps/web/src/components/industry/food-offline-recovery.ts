import { withOfflineSelection } from './food-offline-selection.js';
import { offlineRegisterLauncherPath } from './food-offline-workspace.js';

// Workspace-only status and recovery. The pinned offline launcher and journal
// remain unchanged; this never stages an enrollment or carries a credential.
const workspace='/app/apps/food-truck-ops';
const origin='https://app.operatoros.net';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Setup={tenant:string;actor:string;drawer:string;menu:string;station:string};

function parseSetup(value:unknown):Setup {
  if(!value||typeof value!=='object')throw new Error('OFFLINE_SETUP_UNCONFIRMED');
  const {tenant,actor,drawer,menu,station}=value as Record<keyof Setup,unknown>;
  const setup={tenant,actor,drawer,menu,station};
  if(!Object.values(setup).every(id=>typeof id==='string'&&uuid.test(id)))
    throw new Error('OFFLINE_SETUP_UNCONFIRMED');
  return setup as Setup;
}

type OfflineSetupStatus={state:'ready'}|{state:'pending'}|{state:'used'};

export async function readWorkspaceOfflineStatus(tenant:string,drawer:string,signal?:AbortSignal):Promise<OfflineSetupStatus> {
  if(!isSecureContext||location.href!==origin+workspace||!uuid.test(tenant)||!uuid.test(drawer))
    throw new Error('OFFLINE_WORKSPACE_REQUIRED');
  const endpoint='/api/modules/food-truck-ops/register/drawers/'+drawer+'/offline/setup';
  const response=await fetch(endpoint,{credentials:'same-origin',redirect:'error',cache:'no-store',
    referrerPolicy:'no-referrer',headers:{'X-Tenant-Id':tenant},signal});
  if(response.redirected||response.url!==origin+endpoint||
    !/\bno-store\b/i.test(response.headers.get('cache-control')??'')||
    !/^application\/json(?:;|$)/i.test(response.headers.get('content-type')??''))
    throw new Error('OFFLINE_SETUP_UNCONFIRMED');
  if(response.status===409){
    const error:unknown=await response.json();
    if(error&&typeof error==='object'&&'code' in error&&error.code==='REGISTER_DRAWER_OFFLINE_PENDING')return {state:'pending'};
    if(error&&typeof error==='object'&&'code' in error&&error.code==='REGISTER_DRAWER_OFFLINE_ALREADY_USED')return {state:'used'};
    throw new Error('OFFLINE_SETUP_UNCONFIRMED');
  }
  if(response.status!==200)throw new Error('OFFLINE_SETUP_UNCONFIRMED');
  const setup=parseSetup(await response.json());
  if(tenant!==setup.tenant||drawer!==setup.drawer)throw new Error('OFFLINE_SETUP_UNCONFIRMED');
  return {state:'ready'};
}

// Recovery is not enrollment. The server must confirm its original hold and
// this browser must still contain the selected cashier/station/drawer locator.
export async function resumeWorkspaceOfflineDrawer(tenant:string,drawer:string,actor:string,station:string) {
  if(!uuid.test(actor)||!uuid.test(station))throw new Error('OFFLINE_SETUP_UNCONFIRMED');
  const result=await readWorkspaceOfflineStatus(tenant,drawer);
  if(result.state!=='pending')throw new Error('OFFLINE_SETUP_UNCONFIRMED');
  return withOfflineSelection(async current=>{
    if(!current||current.tenant!==tenant||current.drawer!==drawer||current.actor!==actor||current.station!==station)
      throw new Error('OFFLINE_DRAWER_NOT_SELECTED');
    location.assign(offlineRegisterLauncherPath);
  });
}


export type OfflineRecoveryEvidence={tenant:string;actor:string;drawer:string;station:string;grantId:string;menuId:string}&
  ({state:'pending'}|{state:'reconciled';reconciledAt:string;sourceDigest:string;sales:{orderId:string;receiptId:string;appliedCents:number;changeCents:number}[]});
export async function readWorkspaceOfflineRecovery(tenant:string,drawer:string,actor:string,station:string):Promise<OfflineRecoveryEvidence>{
  if(!isSecureContext||location.href!==origin+workspace||![tenant,drawer,actor,station].every(id=>uuid.test(id)))
    throw Error('OFFLINE_WORKSPACE_REQUIRED');
  const endpoint='/api/modules/food-truck-ops/register/drawers/'+drawer+'/offline/recovery';
  const response=await fetch(endpoint,{credentials:'same-origin',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',headers:{'X-Tenant-Id':tenant}});
  if(response.status!==200||response.redirected||response.url!==origin+endpoint||!/\bno-store\b/i.test(response.headers.get('cache-control')??'')||
    !/^application\/json(?:;|$)/i.test(response.headers.get('content-type')??''))throw Error('Original offline batch not verified.');
  const value=await response.json() as OfflineRecoveryEvidence;
  if(!value||value.tenant!==tenant||value.actor!==actor||value.drawer!==drawer||value.station!==station||!uuid.test(value.grantId)||!uuid.test(value.menuId))
    throw Error('Original offline batch did not match this drawer.');
  if(value.state==='pending'){
    if('sales' in value||'sourceDigest' in value||'reconciledAt' in value)throw Error('Pending batch cannot confirm receipts.');
    return value;
  }
  if(value.state!=='reconciled'||!/^[a-f0-9]{64}$/.test(value.sourceDigest)||!Number.isFinite(Date.parse(value.reconciledAt))||
    !Array.isArray(value.sales)||value.sales.length>40||value.sales.some(r=>!r||!uuid.test(r.orderId)||!uuid.test(r.receiptId)||
      !Number.isSafeInteger(r.appliedCents)||r.appliedCents<=0||r.appliedCents>999999999||!Number.isSafeInteger(r.changeCents)||r.changeCents<0||r.changeCents>999999998)||
    new Set(value.sales.map(r=>r.orderId)).size!==value.sales.length||new Set(value.sales.map(r=>r.receiptId)).size!==value.sales.length)
      throw Error('Original offline receipt index could not be verified.');
  return value;
}
