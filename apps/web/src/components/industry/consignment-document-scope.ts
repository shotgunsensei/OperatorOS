type Expected={statementId:string;version:number;month:string;offset:number;snapshot?:string;archive:Record<string,unknown>};
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const sha=(v:unknown):v is string=>typeof v==='string'&&v.length===64&&/^[0-9a-f]+$/.test(v);
const date=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const totalKeys=['openingCents','salePayableCents','recordedPaidCents','recordedReturnCents','adjustmentCents','closingCents'] as const;
export function matchesConsignmentDocumentScope(response:unknown,expected:Expected):boolean{
  if(!record(response)||!record(response.scope)||!record(response.statement)||!record(response.inventory)||!record(response.archiveProof))return false;
  const {scope,statement,inventory,archiveProof}=response;
  if(!sha(expected.archive.sourceDigest)||archiveProof.sourceDigest!==expected.archive.sourceDigest||archiveProof.verified!==true||
    !Number.isSafeInteger(archiveProof.totalSources)||Number(archiveProof.totalSources)<0||Number(archiveProof.totalSources)>10000||
    !totalKeys.every(k=>Number.isSafeInteger(statement[k])&&statement[k]===expected.archive[k])||
    statement.periodStart!==expected.archive.periodStart||statement.periodThrough!==expected.archive.periodThrough||
    !date(statement.periodStart)||!date(statement.periodThrough)||typeof statement.name!=='string'||!statement.name.trim()||statement.name.length>72||
    Number(statement.salePayableCents)<0||Number(statement.recordedPaidCents)<0||Number(statement.recordedReturnCents)<0||
    BigInt(Number(statement.openingCents))+BigInt(Number(statement.salePayableCents))-BigInt(Number(statement.recordedPaidCents))-BigInt(Number(statement.recordedReturnCents))+BigInt(Number(statement.adjustmentCents))!==BigInt(Number(statement.closingCents)))return false;
  if(!date(inventory.asOf)||!Number.isSafeInteger(inventory.knownActive)||Number(inventory.knownActive)<0||Number(inventory.knownActive)>500||
    !Number.isSafeInteger(inventory.omitted)||Number(inventory.omitted)<0||Number(inventory.omitted)>Number(inventory.knownActive)||
    !Array.isArray(inventory.lines)||inventory.lines.length!==Math.min(25,Math.max(0,Number(inventory.knownActive)-Number(inventory.omitted)-expected.offset))||
    !inventory.lines.every(line=>record(line)&&typeof line.label==='string'&&line.label.length<=72&&
      (line.sku===null||typeof line.sku==='string'&&line.sku.length<=48)&&['Received','On floor'].includes(String(line.stage))&&
      Number.isSafeInteger(line.askingCents)&&Number(line.askingCents)>0&&Number(line.askingCents)<=99999999))return false;
  return scope.statementId===expected.statementId&&scope.version===expected.version&&scope.offset===expected.offset&&
    typeof expected.month==='string'&&/^\d{4}-(?:0[1-9]|1[0-2])$/.test(expected.month)&&statement.month===expected.month&&
    sha(inventory.snapshot)&&(!expected.snapshot||inventory.snapshot===expected.snapshot)&&
    (Number(inventory.knownActive)-Number(inventory.omitted)>expected.offset+25?inventory.nextOffset===expected.offset+25&&Number(inventory.nextOffset)<500:inventory.nextOffset===null);
}
