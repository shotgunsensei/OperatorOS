import {createHash} from 'node:crypto';
type Data=Record<string,string|number|boolean|null>;
export const constructionEquipmentWarrantyEditionType='construction_equipment_warranty_edition_v1';
const keys=['projectId','assetTag','equipment','warrantyReference','startsOn','endsOn','sourceId','sourceSha256',
  'sourceSerial','sourceAttestedAt','reviewNote','reviewerId','edition','previousId','previousSha256'] as const;
export function constructionEquipmentEditionDigest(data:Data) {return createHash('sha256').update(JSON.stringify(Object.fromEntries(keys.map(key=>[key,data[key]])))).digest('hex');}

export function verifiesConstructionEquipmentEdition(data:Data,actorId:string){
  return data.editionSha256===constructionEquipmentEditionDigest(data)&&data.reviewerId===actorId;
}