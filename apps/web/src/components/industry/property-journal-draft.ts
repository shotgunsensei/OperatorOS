type DraftLine={fund:string;label:string;amount:string};
function cents(value:string){
 if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(value))return null;
 const [whole,middle='']=value.split('.');const n=Number(whole)*100+Number(middle.padEnd(2,'0'));return n>0?n:null;
}
export const MAX_JOURNAL_LINES=4;
// Match the per-entry limit enforced by property period movement.
const MAX_JOURNAL_ENTRY_CENTS=999_999_999;
export function checkSplitJournalDraft(debit:readonly DraftLine[],credit:readonly DraftLine[]){
 if(!debit.length||!credit.length||debit.length>MAX_JOURNAL_LINES||credit.length>MAX_JOURNAL_LINES)
  return {ok:false,error:'Enter one to four lines on each side.'} as const;
 const lines=[...debit,...credit], fund=debit[0].fund;
 if(!['operating','reserve'].includes(fund)||lines.some(line=>line.fund!==fund))
  return {ok:false,error:'Use the same operating or reserve fund for every line.'} as const;
 const names=lines.map(line=>line.label.trim().normalize('NFKC').replace(/ +/g,' ').toLowerCase());
 if(names.some((name,i)=>!name||lines[i].label.length>60||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(lines[i].label))||new Set(names).size!==names.length)
  return {ok:false,error:'Enter a distinct account label for every line. Combine amounts for the same account.'} as const;
 const amounts=lines.map(line=>cents(line.amount.trim()));
 if(amounts.some(amount=>amount===null))return {ok:false,error:'All amounts must be positive USD with at most two decimals.'} as const;
 const sum=(values:typeof amounts)=>values.reduce<number>((total,value)=>total+(value??0),0);
 const a=sum(amounts.slice(0,debit.length)),b=sum(amounts.slice(debit.length));
 if(Math.max(a,b)>MAX_JOURNAL_ENTRY_CENTS)
  return {ok:false,error:'A single journal draft cannot exceed $9,999,999.99 on either side.'} as const;
 if(a!==b)return {ok:false,error:'Debits and credits differ by '+Math.abs(a-b)+' cents.'} as const;
 return {ok:true,fund,amountCents:a} as const;
}
export function checkJournalDraft(debit:DraftLine,credit:DraftLine){
 return checkSplitJournalDraft([debit],[credit]);
}

export function suggestJournalMissingAmount(debit:readonly DraftLine[],credit:readonly DraftLine[]){
 if(!debit.length||!credit.length||debit.length>MAX_JOURNAL_LINES||credit.length>MAX_JOURNAL_LINES)return null;
 const lines=[...debit,...credit];
 const blanks=lines.flatMap((line,i)=>line.amount.trim()?[]:[i]);
 if(blanks.length!==1)return null;
 const index=blanks[0],amounts=lines.map((line,i)=>i===index?0:cents(line.amount.trim()));
 if(amounts.some(amount=>amount===null))return null;
 const net=amounts.reduce<number>((total,value,i)=>total+(i<debit.length?1:-1)*(value??0),0);
 const difference=index<debit.length?-net:net;
 if(difference<=0||difference>MAX_JOURNAL_ENTRY_CENTS)return null;
 const amount=Math.floor(difference/100)+'.'+String(difference%100).padStart(2,'0');
 const completed=lines.map((line,i)=>i===index?{...line,amount}:line);
 if(!checkSplitJournalDraft(completed.slice(0,debit.length),completed.slice(debit.length)).ok)return null;
 return index<debit.length?{side:'Debit',line:index+1,amount} as const:{side:'Credit',line:index-debit.length+1,amount} as const;
}

export function formatPropertyJournalHandoff(debit:readonly DraftLine[],credit:readonly DraftLine[]){
 const verified=checkSplitJournalDraft(debit,credit);
 if(!verified.ok)return null;
 const dollars=(amount:number)=>'$'+Math.floor(amount/100)+'.'+String(amount%100).padStart(2,'0');
 const rows=(side:string,lines:readonly DraftLine[])=>lines.map(line=>
  side+' | '+line.label.trim()+' | '+dollars(cents(line.amount.trim())!));
 return ['HOA journal draft - internal handoff only','Not saved, posted, or bookkeeper-approved.',
  'Fund: '+(verified.fund==='operating'?'Operating':'Reserve'),'',
  ...rows('DEBIT',debit),...rows('CREDIT',credit),'','Total per side: '+dollars(verified.amountCents),''].join('\r\n');
}
