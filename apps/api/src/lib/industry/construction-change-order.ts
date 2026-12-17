type Data=Record<string,string|number|boolean|null>;
type State={status:string;data:Data};
const validId=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const maxCents=999_999_999;
const costPattern=/^(0|-?[1-9][0-9]{0,8})$/;
const dayPattern=/^(0|-?[1-9][0-9]{0,3})$/;
const allowances={estimateId:36,scope:1400,costDeltaCents:10,scheduleDeltaDays:5,reason:550};
const fixedKeys=Object.keys(allowances) as (keyof typeof allowances)[];

function parseChangeOrder(input:unknown) {
  if(!input || typeof input!=='object' || Array.isArray(input))throw new Error('INDUSTRY_FIELDS_INVALID');
  const source=input as Record<string,unknown>;
  if(Object.keys(source).length!==fixedKeys.length||Object.keys(source).some(key=>!Object.hasOwn(allowances,key))) {
    throw new Error('INDUSTRY_FIELDS_INVALID');
  }
  const result:Record<string,string>={};
  for(const key of fixedKeys){
    const raw=source[key];
    if(typeof raw!=='string')throw new Error('INDUSTRY_FIELDS_INVALID');
    const value=raw.trim();
    if(!value||value.length>allowances[key])throw new Error('INDUSTRY_FIELDS_INVALID');
    result[key]=value;
  }
  if(!validId.test(result.estimateId)||!costPattern.test(result.costDeltaCents)||!dayPattern.test(result.scheduleDeltaDays)) {
    throw new Error('INDUSTRY_FIELDS_INVALID');
  }
  if(Math.abs(Number(result.scheduleDeltaDays))>730)throw new Error('INDUSTRY_FIELDS_INVALID');
  return result;
}

/** Invoke after tenant/module/parent scope has been resolved, under its mutation lock. */
export function checkConstructionChangeOrderBaseline(parent:State,next:State) {
  if(parent.status!=='accepted')throw new Error('Choose the accepted estimate for this change proposal.');
  const source=['laborCents','materialCents','allowanceCents'].map(key=>parent.data[key]);
  if(source.some(value=>typeof value!=='string'||!/^(0|[1-9][0-9]{0,8})$/.test(value))) {
    throw new Error('This estimate does not have a usable saved price.');
  }
  const baselineCents=source.reduce<number>((sum,value)=>sum+Number(value),0);
  const delta=next.data.costDeltaCents;
  if(typeof delta!=='string'||!costPattern.test(delta))throw new Error('Enter a valid cost change.');
  const proposedCents=baselineCents+Number(delta);
  if(baselineCents<1||baselineCents>maxCents||proposedCents<1||proposedCents>maxCents){
    throw new Error('The proposed total must be between one cent and $9,999,999.99.');
  }
  return {baselineCents,proposedCents};
}

/** Intentionally not registered until the guarded transaction hook is integrated. */
export const constructionChangeOrder = {
  parse:parseChangeOrder,initial:'draft',managerOnly:true,
  parent:{kind:'job_estimate',field:'estimateId'},
  transitions:{draft:['ready_for_review','withdrawn'],ready_for_review:['withdrawn'],withdrawn:[]},
  validateState(next:State,current?:State){
    if(current?.status==='withdrawn')throw new Error('A withdrawn proposal cannot be overwritten.');
    if(current?.status==='ready_for_review' &&
      (next.status==='ready_for_review'||fixedKeys.some(key=>next.data[key]!==current.data[key]))) {
      throw new Error('This review proposal is locked. Withdraw it or create another draft.');
    }
  },
};
