/** Versioned fixed operational material. A published guide stores the exact
 * canonical snapshot; changed copy must use a new versioned id. No external
 * links, identities, passwords, child/care/security or payment instructions. */
export const churchRoleMaterialIds=['audio-station-v1','presentation-v1','adult-guest-assistance-v1','room-turnover-v1'] as const;
export type ChurchRoleMaterialId=typeof churchRoleMaterialIds[number];
export type ChurchRoleMaterial={id:ChurchRoleMaterialId;title:string;sections:readonly {title:string;items:readonly string[]}[]};
const guides:Record<ChurchRoleMaterialId,ChurchRoleMaterial>={
 'audio-station-v1':{id:'audio-station-v1',title:'Audio station guide',sections:[
  {title:'Before service',items:['Check the assigned console, approved inputs and monitor cue sheet with the coordinator.','Confirm microphones and batteries are present; leave outputs muted until the sound lead approves a sound check.']},
  {title:'During service',items:['Follow the current cue sheet; change only the controls assigned to your role.','Report unexpected clipping, interference or missing signal to the sound lead instead of improvising a repair.']},
  {title:'After service',items:['Return microphones and approved accessories to their assigned storage.','Record any observed equipment issue through the service coordinator; do not certify that repairs were completed.']},
 ]},
 'presentation-v1':{id:'presentation-v1',title:'Presentation and livestream guide',sections:[
  {title:'Before service',items:['Confirm the assigned slide deck and cue order with the coordinator.','Check the preview output and approved source; do not publish or change a stream without the lead.']},
  {title:'During service',items:['Advance only the approved current cue. If timing changes, wait for the coordinator.','If an output becomes unavailable, notify the producer; do not share private content or change access settings.']},
  {title:'After service',items:['Return to the approved standby view and confirm handoff to the producer.','Report missing media or timing problems without retaining personal information.']},
 ]},
 'adult-guest-assistance-v1':{id:'adult-guest-assistance-v1',title:'Adult guest assistance guide',sections:[
  {title:'Before service',items:['Meet the coordinator and confirm your assigned adult guest assistance station.','Review approved public directions and accessibility guidance; keep the entrance clear.']},
  {title:'During service',items:['Offer directions to adult guests and refer unresolved questions to the coordinator.','Do not collect names, contact details, or personal information; this role does not authorize access or admission decisions.']},
  {title:'After service',items:['Return any assigned wayfinding materials and report the station condition.','Hand off unresolved operational issues to the coordinator without recording personal details.']},
 ]},
 'room-turnover-v1':{id:'room-turnover-v1',title:'Room and equipment turnover guide',sections:[
  {title:'Before service',items:['Check the coordinator-approved room arrangement and assigned equipment list.','Keep exits and access routes clear; report damage or unsafe conditions rather than moving unfamiliar equipment.']},
  {title:'During service',items:['Handle only equipment specifically assigned to your role and follow the coordinator instructions.','Do not make repairs, certify readiness, or release equipment to another team without review.']},
  {title:'After service',items:['Reset assigned furniture and return equipment to its designated storage.','Record observed missing items, damage, or unfinished cleanup for independent coordinator verification.']},
 ]},
};
export function churchRoleMaterialPack(id:unknown):ChurchRoleMaterial|null{
 return typeof id==='string'&&Object.hasOwn(guides,id)?guides[id as ChurchRoleMaterialId]:null;
}
export function exactChurchRoleMaterial(value:unknown):value is ChurchRoleMaterial{
 if(!value||typeof value!=='object'||!('id' in value))return false;
 const expected=churchRoleMaterialPack(value.id);
 return !!expected&&JSON.stringify(value)===JSON.stringify(expected);
}
