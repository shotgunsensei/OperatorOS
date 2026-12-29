// Convert only a physically observed mass or volume reading into the integer
// unit that the existing ingredient record accepts. No mass/volume/density
// assumptions, recipe conversion, purchase or stock write occur here.
export const measuredUnits={
  kg:{label:'kilograms (kg)',symbol:'kg',target:'g',factor:1000n,scale:0},
  lb:{label:'pounds (lb)',symbol:'lb',target:'g',factor:45359237n,scale:5},
  oz:{label:'ounces by weight (oz)',symbol:'oz',target:'g',factor:28349523125n,scale:9},
  L:{label:'liters (L)',symbol:'L',target:'mL',factor:1000n,scale:0},
  fl_oz:{label:'US fluid ounces (fl oz)',symbol:'US fl oz',target:'mL',factor:295735295625n,scale:10},
} as const;
export type MeasuredUnit=keyof typeof measuredUnits;
export type MeasuredConversion={source:string;unit:MeasuredUnit;target:'g'|'mL';exact:string;quantity:number;rounded:boolean;note:string};
export function convertObservedReading(raw:string,unit:MeasuredUnit,target:'g'|'mL'):MeasuredConversion|null{
  const source=raw.trim(),m=/^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(source),definition=measuredUnits[unit];
  if(!m||!definition||definition.target!==target)return null;
  const fraction=m[2]??'',scale=definition.scale+fraction.length;
  const numerator=BigInt(m[1]+fraction)*definition.factor,denominator=10n**BigInt(scale);
  const whole=numerator/denominator,remainder=numerator%denominator;
  // Whole native storage unit; nearest with ties upward. Any non-integer
  // source explicitly requires the operator to confirm this approximation.
  const rounded=whole+(remainder*2n>=denominator?1n:0n);
  // Preserve the native meaning of measured zero; a positive reading may
  // never collapse into an asserted zero inventory observation.
  if(rounded>999999999n||(numerator>0n&&rounded===0n))return null;
  const exact=whole.toString()+(remainder?'.'+remainder.toString().padStart(scale,'0').replace(/0+$/,''):'');
  const quantity=Number(rounded),normalized=BigInt(m[1]).toString()+(fraction?'.'+fraction:'');
  const note='Observed '+normalized+' '+definition.symbol+'; '+(remainder?'rounded nearest ':'exact ')+quantity+' '+target;
  return {source:normalized,unit,target,exact,quantity,rounded:remainder!==0n,note};
}
