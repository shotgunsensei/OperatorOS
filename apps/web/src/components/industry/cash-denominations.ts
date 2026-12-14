export const denoms=[
 ['bill-100','$100 bills',10000],['bill-50','$50 bills',5000],['bill-20','$20 bills',2000],['bill-10','$10 bills',1000],
 ['bill-5','$5 bills',500],['bill-2','$2 bills',200],['bill-1','$1 bills',100],['coin-1','$1 coins',100],
 ['coin-50','50¢ coins',50],['coin-25','25¢ coins',25],['coin-10','10¢ coins',10],['coin-5','5¢ coins',5],['coin-1c','1¢ coins',1],
] as const;
type Denomination=typeof denoms[number][0];
export function countedDenominations(counts:Partial<Record<Denomination,string>>){
 let entered=false,total=0;
 for(const [key,,cents] of denoms){
   const text=counts[key]??'';
   if(!text)continue;
   if(!/^\d{1,8}$/.test(text))return {entered:true,total:null};
   entered=true;total+=Number(text)*cents;
 }
 return {entered,total};
}
