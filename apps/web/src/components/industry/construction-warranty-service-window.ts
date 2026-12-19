function localDateTime(value:string){
  const date=new Date(value);
  const pad=(part:number)=>String(part).padStart(2,'0');
  const roundTrip=[date.getFullYear(),pad(date.getMonth()+1),pad(date.getDate())].join('-')+
    'T'+pad(date.getHours())+':'+pad(date.getMinutes());
  return Number.isFinite(date.getTime())&&roundTrip===value?date:null;
}

export function reviewWarrantyServiceWindow(start:string,end:string):
  {ok:true;startsAt:string;endsAt:string}|{ok:false;field:'start'|'end'}{
  const begins=localDateTime(start);
  if(!begins)return {ok:false,field:'start'};
  const finishes=localDateTime(end);
  const duration=finishes?finishes.getTime()-begins.getTime():NaN;
  if(!finishes||!Number.isFinite(duration)||duration<=0||duration>16*3600000)return {ok:false,field:'end'};
  return {ok:true,startsAt:begins.toISOString(),endsAt:finishes.toISOString()};
}
