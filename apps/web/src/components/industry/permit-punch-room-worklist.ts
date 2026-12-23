type Row={status:string;data:{projectId?:unknown;location?:unknown;[key:string]:unknown}};
type Room={key:string;name:string;active:number;ready:number;accepted:number;total:number};
export const punchRoomKey=(location:unknown)=>typeof location==='string'&&location.trim()?'room:'+location:'unrecorded';
export const punchRoomMatches=(location:unknown,key:string)=>key==='all'||punchRoomKey(location)===key;
export function punchRoomOptions(rows:Row[],projectId:string):Room[]{
 const list=new Map<string,Room>();
 for(const row of rows){
  if(row.data?.projectId!==projectId||!['open','rework','ready','accepted'].includes(row.status))continue;
  const key=punchRoomKey(row.data.location);
  let room=list.get(key);
  if(!room){room={key,name:key==='unrecorded'?'Location not recorded':String(row.data.location),active:0,ready:0,accepted:0,total:0};list.set(key,room);}
  room.total++;
  if(row.status==='open'||row.status==='rework')room.active++;
  else if(row.status==='ready')room.ready++;
  else room.accepted++;
 }
 return [...list.values()].sort((a,b)=>a.key==='unrecorded'?1:b.key==='unrecorded'?-1:a.key<b.key?-1:a.key>b.key?1:0);
}
export function nextPunchRoom(rooms:Room[],currentKey:string,stage:string):string|undefined{
 const index=currentKey==='all'?-1:rooms.findIndex(room=>room.key===currentKey);
 if(currentKey!=='all'&&index===-1)return undefined;
 const count=(room:Room)=>stage==='all'?room.total:stage==='active'?room.active:stage==='ready'?room.ready:stage==='accepted'?room.accepted:0;
 return rooms.slice(index+1).find(room=>count(room)>0)?.key;
}
