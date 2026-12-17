const maxTender=899_999_991;
export function cashPreviewCents(input:string,max=maxTender):number|null{
 const value=input.trim();
 if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(value))return null;
 const [whole,decimal='']=value.split('.');
 const cents=Number(whole)*100+Number(decimal.padEnd(2,'0'));
 return cents<=max?cents:null;
}
export function cashChangePreview(proceeds:number,taxText:string,handedText:string){
 const taxCents=cashPreviewCents(taxText,99_999_999);
 if(!Number.isSafeInteger(proceeds)||proceeds<1||taxCents===null||proceeds+taxCents>maxTender)return null;
 const total=proceeds+taxCents,handed=cashPreviewCents(handedText);
 return {total,handed,change:handed===null?null:Math.max(0,handed-total),short:handed===null?null:Math.max(0,total-handed)};
}
export function cashReviewExpiry(endings:unknown[]){
 if(!endings.length||endings.some(x=>typeof x!=='string'||!Number.isFinite(Date.parse(x))))return null;
 return Math.min(...endings.map(x=>Date.parse(String(x))));
}
