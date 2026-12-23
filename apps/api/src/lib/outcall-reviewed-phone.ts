type ReviewedPhone={kind:'reviewed';phoneMasked:string;verifiedAt:number};
type PhoneReview=ReviewedPhone|{kind:'legacy'}|{kind:'invalid'};
/** Optional review basis. The actual destination always comes from locked server settings. */
export function parseOutCallReviewedPhone(input:unknown):PhoneReview{
 if(!input||typeof input!=='object'||Array.isArray(input))return {kind:'invalid'};
 const row=input as Record<string,unknown>;
 if(!Object.hasOwn(row,'expectedPhoneMasked')&&!Object.hasOwn(row,'expectedPhoneVerifiedAt'))return {kind:'legacy'};
 const mask=row.expectedPhoneMasked,time=row.expectedPhoneVerifiedAt;
 if(typeof mask!=='string'||!/^\+\d{1,3}••••\d{4}$/.test(mask)||typeof time!=='string'||
   !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?Z$/.test(time))return {kind:'invalid'};
 const verifiedAt=Date.parse(time);
 if(!Number.isFinite(verifiedAt)||new Date(verifiedAt).toISOString().slice(0,10)!==time.slice(0,10))return {kind:'invalid'};
 return {kind:'reviewed',phoneMasked:mask,verifiedAt};
}
export function outCallReviewedPhoneMatches(review:PhoneReview,mask:unknown,verifiedAt:unknown):boolean{
 if(review.kind==='legacy')return true;
 if(review.kind==='invalid'||mask!==review.phoneMasked)return false;
 const instant=verifiedAt instanceof Date?verifiedAt.getTime():typeof verifiedAt==='string'?Date.parse(verifiedAt):NaN;
 return Number.isFinite(instant)&&instant===review.verifiedAt;
}
