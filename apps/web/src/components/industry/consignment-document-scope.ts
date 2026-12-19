type Expected={statementId:string;version:number;month:string;offset:number;snapshot?:string};
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const sha=(v:unknown):v is string=>typeof v==='string'&&v.length===64&&/^[0-9a-f]+$/.test(v);

export function matchesConsignmentDocumentScope(response:unknown,expected:Expected):boolean{
  if(!record(response)||!record(response.scope)||!record(response.statement)||!record(response.inventory))return false;
  const {scope,statement,inventory}=response;
  return scope.statementId===expected.statementId&&scope.version===expected.version&&scope.offset===expected.offset&&
    typeof expected.month==='string'&&/^\d{4}-(?:0[1-9]|1[0-2])$/.test(expected.month)&&statement.month===expected.month&&
    sha(inventory.snapshot)&&(!expected.snapshot||inventory.snapshot===expected.snapshot)&&Array.isArray(inventory.lines)&&
    inventory.lines.length<=25&&(inventory.nextOffset===null||
      (inventory.nextOffset===expected.offset+25&&inventory.nextOffset<500));
}
