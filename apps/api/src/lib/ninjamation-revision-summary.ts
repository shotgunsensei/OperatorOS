// Change locations only. Never return historical source text or infer execution safety.
export type RevisionRegion={previousStart:number;previousCount:number;currentStart:number;currentCount:number};
export function summarizeScriptRevision(previous:string,current:string){
 const a=previous.split('\n'),b=current.split('\n');let prefix=0,suffix=0;
 while(prefix<a.length&&prefix<b.length&&a[prefix]===b[prefix])prefix++;
 while(suffix<a.length-prefix&&suffix<b.length-prefix&&a[a.length-1-suffix]===b[b.length-1-suffix])suffix++;
 const n=a.length-prefix-suffix,m=b.length-prefix-suffix;
 const coarse=()=>({previousLines:a.length,currentLines:b.length,identical:previous===current,precision:'bounded_region' as const,regions:n||m?[{previousStart:prefix+1,previousCount:n,currentStart:prefix+1,currentCount:m}]:[]});
 if((n+1)*(m+1)>1_000_000)return coarse();
 const regions:RevisionRegion[]=[],width=m+1,table=new Uint32Array((n+1)*(m+1));
 for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--)table[i*width+j]=a[prefix+i]===b[prefix+j]?1+table[(i+1)*width+j+1]:Math.max(table[(i+1)*width+j],table[i*width+j+1]);
 let i=0,j=0,startI=-1,startJ=-1;
 const flush=()=>{if(startI>=0){regions.push({previousStart:prefix+startI+1,previousCount:i-startI,currentStart:prefix+startJ+1,currentCount:j-startJ});startI=startJ=-1;}};
 while(i<n||j<m){if(i<n&&j<m&&a[prefix+i]===b[prefix+j]){flush();i++;j++;}else{if(startI<0){startI=i;startJ=j;}if(i<n&&(j===m||table[(i+1)*width+j]>=table[i*width+j+1]))i++;else j++;}if(regions.length>300)return coarse();}
 flush();if(regions.length>300)return coarse();
 return {previousLines:a.length,currentLines:b.length,identical:previous===current,precision:'line_changes' as const,regions};
}
