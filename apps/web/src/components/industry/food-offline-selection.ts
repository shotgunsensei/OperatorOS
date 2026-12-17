// One non-bearer locator per controlled launcher, independent of the signed
// journal. Every mutation runs under a browser-wide lock before drawer locks.
export type OfflineSelection={
  tenant:string;actor:string;drawer:string;menu:string;station:string;grantId:string;
  state:'linking'|'linked';
};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const database='operatoros-offline-launcher-selection-v1';
const store='current';
const entry='selected';
const keys=['tenant','actor','drawer','menu','station','grantId'] as const;

function open():Promise<IDBDatabase> {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(database,1);
    let blocked=false;
    const unavailable=()=>reject(new Error('OFFLINE_SELECTION_UNAVAILABLE'));
    request.onupgradeneeded=()=>request.result.createObjectStore(store);
    request.onerror=unavailable;
    request.onblocked=()=>{blocked=true;unavailable();};
    request.onsuccess=()=>{
      const db=request.result;
      if(blocked){db.close();return;}
      db.onversionchange=()=>db.close();
      resolve(db);
    };
  });
}

function read(db:IDBDatabase):Promise<OfflineSelection|null> {
  return new Promise((resolve,reject)=>{
    const request=db.transaction(store,'readonly').objectStore(store).get(entry);
    request.onerror=()=>reject(new Error('OFFLINE_SELECTION_UNAVAILABLE'));
    request.onsuccess=()=>{
      const value=request.result;
      if(value===undefined){resolve(null);return;}
      if(!value||typeof value!=='object'||!keys.every(k=>typeof value[k]==='string'&&uuid.test(value[k]))||
        (value.state!=='linking'&&value.state!=='linked')){
        reject(new Error('OFFLINE_SELECTION_UNAVAILABLE'));return;
      }
      const {tenant,actor,drawer,menu,station,grantId,state}=value as OfflineSelection;
      resolve({tenant,actor,drawer,menu,station,grantId,state});
    };
  });
}

function write(db:IDBDatabase,value:OfflineSelection|null):Promise<void> {
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(store,'readwrite',{durability:'strict'});
    tx.onabort=()=>reject(new Error('OFFLINE_SELECTION_NOT_SAVED'));
    tx.onerror=()=>reject(new Error('OFFLINE_SELECTION_NOT_SAVED'));
    tx.oncomplete=()=>resolve();
    if(tx.durability!=='strict'){tx.abort();return;}
    const target=tx.objectStore(store);
    if(value)target.put(value,entry);else target.delete(entry);
  });
}

export const sameOfflineSelection=(a:OfflineSelection,b:OfflineSelection)=>keys.every(k=>a[k]===b[k]);

export function withOfflineSelection<T>(
  task:(current:OfflineSelection|null,save:(value:OfflineSelection|null)=>Promise<void>)=>Promise<T>,
):Promise<T> {
  if(!isSecureContext||!indexedDB||!navigator.locks)
    return Promise.reject(new Error('OFFLINE_SELECTION_UNAVAILABLE'));
  return navigator.locks.request(database,{mode:'exclusive',ifAvailable:true},async lock=>{
    if(!lock)throw new Error('OFFLINE_SELECTION_BUSY');
    const db=await open();
    try{return await task(await read(db),value=>write(db,value));}
    finally{db.close();}
  });
}
