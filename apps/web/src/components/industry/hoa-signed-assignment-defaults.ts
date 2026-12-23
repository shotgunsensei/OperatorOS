type Officer={id:string;name:string};
type Source={sourceOwnerId:string;sourceDueOn:string;sourceAction:string};
export type AssignmentFields={officer:string;due:string;directive:string};
export function eligibleAssignmentOfficers(officers:readonly Officer[]):Officer[]{
 return officers.filter(person=>typeof person.id==='string'&&!!person.id&&typeof person.name==='string'&&!!person.name.trim()&&
  officers.filter(other=>other.id===person.id).length===1);
}
function validSignedDate(value:string):boolean{
 if(!/^20\d{2}-\d{2}-\d{2}$/.test(value))return false;
 const date=new Date(value+'T00:00:00Z');
 return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
}
export function signedAssignmentDefaults(source:Source,officers:readonly Officer[]):AssignmentFields{
 const directive=typeof source.sourceAction==='string'?source.sourceAction.trim():'';
 return {officer:eligibleAssignmentOfficers(officers).some(person=>person.id===source.sourceOwnerId)?source.sourceOwnerId:'',
  due:typeof source.sourceDueOn==='string'&&validSignedDate(source.sourceDueOn)?source.sourceDueOn:'',
  directive:directive.length>=5&&directive.length<=600?directive:''};
}
export function fillSignedAssignmentBlanks(current:AssignmentFields,defaults:AssignmentFields):AssignmentFields{
 return {officer:current.officer||defaults.officer,due:current.due||defaults.due,directive:current.directive.trim()?current.directive:defaults.directive};
}
