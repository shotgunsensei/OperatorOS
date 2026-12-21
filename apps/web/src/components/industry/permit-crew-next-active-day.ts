type CrewWindowSource={status:string;data:{startsAt?:unknown;endsAt?:unknown}};

export function localDay(date:Date){
  const at=date.getTime();
  if(!Number.isFinite(at)||date.getFullYear()<1||date.getFullYear()>9999)return '';
  const pad=(value:number,width=2)=>String(value).padStart(width,'0');
  return pad(date.getFullYear(),4)+'-'+pad(date.getMonth()+1)+'-'+pad(date.getDate());
}
export function shiftDay(day:string,delta:number){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return '';
  const date=new Date(day+'T12:00:00');
  if(localDay(date)!==day)return '';
  date.setDate(date.getDate()+delta);
  return localDay(date);
}
export function windowForDay(day:string){
  const next=shiftDay(day,1);
  if(!next)return null;
  const start=new Date(day+'T00:00:00').getTime(),end=new Date(next+'T00:00:00').getTime();
  return Number.isFinite(start)&&Number.isFinite(end)&&end>start?{start,end}:null;
}
export function appointmentWindow(r:CrewWindowSource){
  const {startsAt,endsAt}=r.data;
  if(typeof startsAt!=='string'||typeof endsAt!=='string')return null;
  const start=Date.parse(startsAt),end=Date.parse(endsAt);
  return Number.isFinite(start)&&Number.isFinite(end)&&end>start&&
    new Date(start).toISOString()===startsAt&&new Date(end).toISOString()===endsAt?{start,end}:null;
}

export function nextActiveCrewDay(appointments:readonly CrewWindowSource[],firstDay:string){
  const boundary=windowForDay(firstDay);
  if(!boundary)return '';
  let earliest='';
  for(const appointment of appointments){
    if(appointment.status!=='scheduled'&&appointment.status!=='acknowledged')continue;
    const range=appointmentWindow(appointment);
    if(!range||range.end<=boundary.start)continue;
    const day=range.start<boundary.start?firstDay:localDay(new Date(range.start));
    if(day&&(!earliest||day<earliest))earliest=day;
  }
  return earliest;
}

export function previousActiveCrewDay(appointments:readonly CrewWindowSource[],lastDay:string){
  const boundary=windowForDay(lastDay);
  if(!boundary)return '';
  let latest='';
  for(const appointment of appointments){
    if(appointment.status!=='scheduled'&&appointment.status!=='acknowledged')continue;
    const range=appointmentWindow(appointment);
    if(!range||range.start>=boundary.end)continue;
    // End is exclusive; midnight is not work on the next local day.
    const day=range.end>=boundary.end?lastDay:localDay(new Date(range.end-1));
    if(day&&(!latest||day>latest))latest=day;
  }
  return latest;
}
