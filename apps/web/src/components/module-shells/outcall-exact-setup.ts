export function normalizeOutCallPhone(value:string):string|null{
  const normalized=value.trim().replace(/[\s().-]/g,'');
  return /^\+[1-9]\d{7,14}$/.test(normalized)?normalized:null;
}
export function maskedOutCallPhone(phone:string):string{
  return phone.length<6?'••••':phone.slice(0,3)+'••••'+phone.slice(-4);
}
export function exactVerificationReceipt(phone:string,value:unknown,kind:'started'|'verified'):boolean{
  if(!value||typeof value!=='object')return false;
  const receipt=value as Record<string,unknown>;
  return receipt[kind]===true&&receipt.phoneMasked===maskedOutCallPhone(phone);
}
export function initialCallbackProfile(profiles:ReadonlyArray<{id?:unknown}>):string{
  return profiles.length===1&&typeof profiles[0].id==='string'?profiles[0].id:'';
}
export function validCallbackProfile(profiles:ReadonlyArray<{id?:unknown}>,selected:string):boolean{
  return !!selected&&profiles.some(row=>row.id===selected);
}
