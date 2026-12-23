export type LinkPair={userId:string;volunteerId:string};
export type LinkState='available'|'linked'|'conflict'|'unavailable';
export type LinkReview=LinkPair&{state:LinkState};
export function exactLinkReview(pair:LinkPair,receipt:unknown):LinkReview|null {
  if(!receipt||typeof receipt!=='object')return null;
  const value=receipt as Partial<LinkReview>;
  if(value.userId!==pair.userId||value.volunteerId!==pair.volunteerId||
    !['available','linked','conflict','unavailable'].includes(value.state??''))return null;
  return {...pair,state:value.state!};
}
export function linkActionAllowed(pair:LinkPair,review:LinkReview|null,action:'link'|'revoke'):boolean {
  return !!review&&review.userId===pair.userId&&review.volunteerId===pair.volunteerId&&
    review.state===(action==='link'?'available':'linked');
}
