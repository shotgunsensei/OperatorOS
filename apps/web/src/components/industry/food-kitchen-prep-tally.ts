type PrepLine={name:unknown;variantName:unknown;quantity:unknown;allergyNotes:unknown;modifiers:unknown};
type PrepTicket={drawerId:string;orderId:string;revision:number;lines:PrepLine[]};
type Plain={name:string;variantName:string;quantity:number};
type Special={drawerId:string;orderId:string;revision:number;count:number};
export const prepTallyTicketKey=(ticket:Pick<PrepTicket,'drawerId'|'orderId'|'revision'>)=>JSON.stringify([ticket.drawerId,ticket.orderId,ticket.revision]);

/** Planning tally only: never group modified, allergy-note, or malformed lines. */
export function buildFoodPrepTally(tickets:PrepTicket[]):{plain:Plain[];special:Special[]} {
  const plain=new Map<string,Plain>();
  const special:Special[]=[];
  for(const ticket of tickets){
    let count=0;
    for(const line of ticket.lines){
      if(typeof line.name!=='string'||!line.name.trim()||typeof line.variantName!=='string'||!line.variantName.trim()||
        typeof line.quantity!=='number'||!Number.isSafeInteger(line.quantity)||line.quantity<=0||
        line.allergyNotes!==''||!Array.isArray(line.modifiers)||line.modifiers.length!==0){count++;continue;}
      const group=JSON.stringify([line.name,line.variantName]);
      const quantity=(plain.get(group)?.quantity??0)+line.quantity;
      if(!Number.isSafeInteger(quantity)){count++;continue;}
      plain.set(group,{name:line.name,variantName:line.variantName,quantity});
    }
    if(count)special.push({drawerId:ticket.drawerId,orderId:ticket.orderId,revision:ticket.revision,count});
  }
  return {plain:[...plain.values()],special};
}
