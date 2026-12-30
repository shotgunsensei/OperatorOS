export type TrialChoice='training_trial_met'|'training_trial_not_met';
export type TrialChoices=TrialChoice[];
const valid=(v:unknown):v is TrialChoices=>Array.isArray(v)&&v.length>=2&&v.length<=8&&v.every(x=>x==='training_trial_met'||x==='training_trial_not_met');
const DATABASE='opos-pet-trial-restart-v1',STORE='sealed',SLOT='one',TTL=20*60*1000;
type Sealed={id:string;key:CryptoKey;iv:Uint8Array;created:number;expires:number;cipher:ArrayBuffer};
const encode=new TextEncoder();
const keyBinding=(scope:string,created:number,expires:number)=>encode.encode(JSON.stringify(['pet-trial-restart-v1',scope,created,expires]));
export function canSealPetTrialRestart(){
  return typeof window!=='undefined'&&window.isSecureContext&&typeof indexedDB!=='undefined'&&
    Boolean(globalThis.crypto?.subtle&&typeof globalThis.crypto.randomUUID==='function');
}
async function open(){
  if(!canSealPetTrialRestart())throw new Error('Secure browser storage unavailable');
  return new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open(DATABASE,1);
    request.onupgradeneeded=()=>request.result.createObjectStore(STORE);
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(new Error('Cannot open sealed storage'));
    request.onblocked=()=>reject(new Error('Sealed storage unavailable'));
  });
}
async function transact<T>(mode:IDBTransactionMode,run:(store:IDBObjectStore,finish:(value:T)=>void)=>void){
  const db=await open();
  try{
    return await new Promise<T>((resolve,reject)=>{
      const tx=db.transaction(STORE,mode);
      let value:T;
      tx.oncomplete=()=>resolve(value);
      tx.onerror=()=>reject(new Error('Sealed storage failed'));
      tx.onabort=()=>reject(new Error('Sealed storage stopped'));
      run(tx.objectStore(STORE),result=>{value=result;});
    });
  }finally{db.close();}
}
export async function discardPetTrialRestart(expected?:string){
  return transact<void>('readwrite',(store,finish)=>{
    if(expected===undefined){store.delete(SLOT);finish();return;}
    const got=store.get(SLOT);
    got.onsuccess=()=>{if(got.result?.id===expected)store.delete(SLOT);finish();};
  });
}
export async function sealPetTrialRestart(scope:string,choices:TrialChoices,validUntil?:number){
  if(!/^[a-f0-9]{64}$/.test(scope)||!valid(choices))throw new Error('Invalid sealed choices');
  const created=Date.now(),expires=Math.min(created+TTL,validUntil??created+TTL),id=crypto.randomUUID();
  if(!Number.isSafeInteger(expires)||expires<=created)throw new Error('Offline preparation expired');
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  // Only the exact fixed-choice tuple is plaintext before sealing. Nothing
  // about account, visit, tenant, access, notes or sharing is serialized.
  const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:keyBinding(scope,created,expires)},key,
    encode.encode(JSON.stringify(choices)));
  if(Date.now()>=expires)throw new Error('Offline preparation expired');
  await transact<void>('readwrite',(store,finish)=>{store.put({id,key,iv,created,expires,cipher} satisfies Sealed,SLOT);finish();});
  return id;
}
export async function openPetTrialRestart(scope:string){
  if(!/^[a-f0-9]{64}$/.test(scope))return null;
  const saved=await transact<Sealed|undefined>('readonly',(store,finish)=>{
    const got=store.get(SLOT);got.onsuccess=()=>finish(got.result);
  });
  if(!saved)return null;
  try{
    if(typeof saved.id!=='string'||!Number.isSafeInteger(saved.created)||!Number.isSafeInteger(saved.expires)||saved.expires<=saved.created||saved.expires-saved.created>TTL||
      Date.now()<saved.created||Date.now()>=saved.expires||saved.key.extractable||saved.key.algorithm.name!=='AES-GCM')
      throw new Error('Scope expired');
    let bytes:ArrayBuffer;
    try{
      bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:saved.iv,additionalData:keyBinding(scope,saved.created,saved.expires)},saved.key,saved.cipher);
    }catch(err){
      // An exact scope for a different visit also fails authentication. That
      // doesn't invalidate this browser's sealed slot; keep it until its TTL.
      // Do not reveal whether the slot is bound to another visit or is damaged.
      if(err instanceof DOMException&&err.name==='OperationError'&&Date.now()<saved.expires)return null;
      throw err;
    }
    const raw:unknown=JSON.parse(new TextDecoder().decode(bytes));
    const choices=valid(raw)?raw:null;
    if(!choices||!valid(choices)||Date.now()>=saved.expires)throw new Error('Malformed or expired sealed choices');
    return {id:saved.id,expires:saved.expires,choices};
  }catch{
    // Only remove this generation; another tab may just have saved a different one.
    if(typeof saved.id==='string')await discardPetTrialRestart(saved.id);
    return null;
  }
}
