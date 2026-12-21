const object=(value:unknown):Record<string,unknown>|null=>
 value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const digest=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const edition=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
const textFields=(row:Record<string,unknown>,keys:readonly string[])=>
 keys.every(key=>typeof row[key]==='string'&&Boolean(row[key]));

function comparisonFields(value:unknown):unknown[]|null{
 const snapshot=object(value),claim=object(snapshot?.claim),asset=object(snapshot?.asset),installation=object(snapshot?.installation);
 if(!snapshot||!claim||!asset||!installation||snapshot.legalCoverageDetermined!==false||
   !textFields(snapshot,['projectId','dateFinding'])||!digest(snapshot.sha256)||
   !textFields(claim,['id'])||!edition(claim.version)||(claim.reported!==null&&typeof claim.reported!=='string')||
   !textFields(asset,['id','assetTag','name','startsOn','endsOn','writtenReference'])||!edition(asset.edition)||!digest(asset.sha256)||
   !textFields(installation,['packetId','entryId','reference','title'])||!edition(installation.packetVersion)||
   !digest(installation.packetSha256)||!digest(installation.entrySha256))return null;
 return [snapshot.projectId,snapshot.sha256,snapshot.dateFinding,claim.id,claim.version,claim.reported,
   asset.id,asset.assetTag,asset.name,asset.edition,asset.startsOn,asset.endsOn,asset.writtenReference,asset.sha256,
   installation.packetId,installation.packetVersion,installation.packetSha256,installation.entryId,
   installation.entrySha256,installation.reference,installation.title];
}

export function matchesWarrantyComparison(saved:unknown,reviewed:unknown):boolean{
 const exact=comparisonFields(reviewed),received=comparisonFields(saved);
 return !!exact&&!!received&&exact.every((field,index)=>field===received[index]);
}
