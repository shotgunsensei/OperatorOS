/** Prepare already-public business answers locally. Never post pasted raw text. */
export type PublicFaqDraft={question:string;answer:string};
export function parsePublicFaqPack(paste:string,existingQuestions:string[],available:number):{rows:PublicFaqDraft[];error:null}|{rows:null;error:string}{
 const reject=(error:string)=>({rows:null,error});
 const canonical=(s:string)=>s.normalize('NFKC').trim().toLowerCase();
 if(paste.length>16000)return reject('Paste no more than eight short public questions and answers.');
 let lines=paste.replace(/\r\n/g,'\n').replace(/\r/g,'\n').split('\n');
 while(lines.length&&lines[0].trim()==='')lines.shift();
 while(lines.length&&lines.at(-1)?.trim()==='')lines.pop();
 if(lines[0]&&['question\tanswer','public question\tpublic answer'].includes(canonical(lines[0])))lines=lines.slice(1);
 if(lines.length<2||lines.length>8||lines.length>available)return reject('Choose two to eight complete public references within the remaining knowledge capacity.');
 const rows:PublicFaqDraft[]=[];
 for(const line of lines){
  const parts=line.split('\t');if(parts.length!==2)return reject('Each row must contain exactly two tab-separated columns: question and answer.');
  const [question,answer]=parts.map(v=>v.trim());
  if(question.length<3||question.length>160||answer.length<3||answer.length>500||/[\x00-\x1f\x7f]/.test(question+answer))return reject('Every question and answer must be complete, single-line public text within the displayed limits.');
  rows.push({question,answer});
 }
 const keys=rows.map(r=>canonical(r.question)),existing=new Set(existingQuestions.map(canonical));
 if(new Set(keys).size!==keys.length||keys.some(k=>existing.has(k)))return reject('A pasted question duplicates another draft row or an enabled saved answer. Remove the duplicate before loading.');
 return {rows,error:null};
}
