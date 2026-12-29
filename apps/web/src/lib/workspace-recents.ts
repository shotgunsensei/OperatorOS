const RECENT_KEY='operatoros.recentApps.v2:';
export const RECENT_MAX=4;
function normalize(value:unknown):string[]{
 return Array.isArray(value)?[...new Set(value.filter((id):id is string=>typeof id==='string'&&/^[a-z0-9][a-z0-9-]{0,79}$/.test(id)))].slice(0,RECENT_MAX):[];
}
/** Never migrate global legacy recents: their original account/organization is unknown. */
export function readWorkspaceRecents(storage:Pick<Storage,'getItem'>,scope:string):string[]{
 try{return normalize(JSON.parse(storage.getItem(RECENT_KEY+scope)??'[]'));}catch{return [];}
}
export function saveWorkspaceRecents(storage:Pick<Storage,'setItem'>,scope:string,slugs:readonly string[]){
 const result=normalize(slugs);try{storage.setItem(RECENT_KEY+scope,JSON.stringify(result));}catch{/* session state remains usable */}return result;
}
export function recentWorkspaceApps<T extends {id:string}>(apps:readonly T[],slugs:readonly string[]):T[]{
 const current=new Map(apps.map(app=>[app.id,app]));return normalize(slugs).flatMap(id=>{const app=current.get(id);return app?[app]:[];});
}