type IntakeTag={id:string;sku:string};
export function findHandoffTag(lines:readonly IntakeTag[],raw:string):{status:'unique';id:string}|{status:'missing'|'ambiguous'}{
 const token=raw.trim().toUpperCase();
 if(!token||token.length>48||/[\x00-\x1f\x7f]/.test(token))return {status:'missing'};
 const matches=lines.filter(line=>line.sku.toUpperCase()===token);
 return matches.length===1?{status:'unique',id:matches[0].id}:matches.length?{status:'ambiguous'}:{status:'missing'};
}
