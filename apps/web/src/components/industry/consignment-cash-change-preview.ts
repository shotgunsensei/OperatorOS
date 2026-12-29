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

/** Exact bounded change planning for the cashier's observed denominations.
 * Uses no recorded drawer balance and never posts or reserves cash. */
export const cashChangeDenominations=[10000,5000,2000,1000,500,100,25,10,5,1] as const;
export type AvailableChangeResult={state:'ready';pieces:Array<{value:number;count:number}>}|{state:'unavailable'|'invalid'|'over_limit'};
export function planAvailableChange(target:number,available:readonly number[]):AvailableChangeResult{
 if(!Number.isSafeInteger(target)||target<0||available.length!==cashChangeDenominations.length||!available.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=9999))return {state:'invalid'};
 if(target>100_000)return {state:'over_limit'};
 if(target===0)return {state:'ready',pieces:[]};
 if(available.reduce((total,n,i)=>total+n*cashChangeDenominations[i],0)<target)return {state:'unavailable'};
 const inf=1_000_000_000,choices:Int32Array[]=[];
 let previous=new Int32Array(target+1);previous.fill(inf);previous[0]=0;
 // Bounded minimum-pieces dynamic programming; per residue sliding minimum
 // avoids enumerating a huge number of individual coins/bills.
 for(const [i,value] of cashChangeDenominations.entries()){
  const next=new Int32Array(target+1),take=new Int32Array(target+1);next.fill(inf);
  const cap=Math.min(available[i],Math.floor(target/value));
  for(let residue=0;residue<value&&residue<=target;residue++){
   const deque:number[]=[];let head=0;
   for(let k=0,a=residue;a<=target;k++,a+=value){
    while(head<deque.length&&deque[head]<k-cap)head++;
    if(previous[a]!==inf){
     const score=previous[a]-k;
     while(deque.length>head&&previous[residue+deque[deque.length-1]*value]-deque[deque.length-1]>=score)deque.pop();
     deque.push(k);
    }
    if(head<deque.length){const start=deque[head],count=k-start;next[a]=previous[residue+start*value]+count;take[a]=count;}
   }
  }
  previous=next;choices.push(take);
 }
 if(previous[target]===inf)return {state:'unavailable'};
 const pieces:Array<{value:number;count:number}>=[];let remaining=target;
 for(let i=cashChangeDenominations.length-1;i>=0;i--){const count=choices[i][remaining],value=cashChangeDenominations[i];if(count){pieces.unshift({value,count});remaining-=count*value;}}
 return remaining===0?{state:'ready',pieces}:{state:'unavailable'};
}
