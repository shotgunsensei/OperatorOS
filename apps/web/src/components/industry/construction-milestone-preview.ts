import {estimateDollarsToCents} from './field-service-reports';

export function constructionMilestonePreview(contract:string,progress:string,prior:string){
 const cap=Number(estimateDollarsToCents(contract));
 const previouslyInvoiced=Number(estimateDollarsToCents(prior));
 if(cap===0)throw new Error('Enter the documented contract amount greater than zero.');
 const match=/^(0|[1-9]\d{0,2})(?:\.(\d{1,2}))?$/.exec(progress.trim());
 const bp=match?Number(match[1])*100+Number((match[2]??'').padEnd(2,'0')):-1;
 if(bp<0||bp>10000)throw new Error('Use progress from 0 to 100 percent with up to two decimal places.');
 // The contract ceiling is <1e9 cents and bp <= 10,000: the numerator is a safe integer.
 const earned=Math.floor((cap*bp+5000)/10000);
 if(previouslyInvoiced>earned)throw new Error('The already invoiced amount exceeds the cumulative amount at this progress. Review the same-basis source figures.');
 return {earned,increment:earned-previouslyInvoiced,unearned:cap-earned};
}
