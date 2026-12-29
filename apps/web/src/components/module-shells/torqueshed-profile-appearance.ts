// Appearance choices are local to an authenticated account and organization.
// Do not migrate the old origin-wide keys: their previous owner is unknown.
export const GARAGE_STYLES = [
  { name: 'Apex', accent: '#fbbf24' },
  { name: 'Pit Lane', accent: '#67e8f9' },
  { name: 'Redline', accent: '#fda4af' },
  { name: 'Steel', accent: '#cbd5e1' },
  { name: 'Vintage Bronze', accent: '#fdba74' },
  { name: 'Track Green', accent: '#86efac' },
] as const;

export const GARAGE_COVERS = [
  { id: 'shop', name: 'The Workshop', image: '/app-brand/torqueshed-hero.webp', position: 'center 52%' },
  { id: 'detail', name: 'Under the Hood', image: '/app-brand/torqueshed-garage-detail-hero.webp', position: 'center 50%' },
  { id: 'classic', name: 'Classic Muscle', image: '/app-brand/torqueshed-classic-muscle-cover.webp', position: '80% center' },
  { id: 'trail', name: 'Trail Built', image: '/app-brand/torqueshed-trail-built-cover.webp', position: '80% center' },
  { id: 'track', name: 'Track Day', image: '/app-brand/torqueshed-track-day-cover.webp', position: '80% center' },
] as const;

export type GarageAppearance = {
  coverId: (typeof GARAGE_COVERS)[number]['id'];
  styleName: (typeof GARAGE_STYLES)[number]['name'];
};
type BrowserStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void };
export const DEFAULT_GARAGE_APPEARANCE: GarageAppearance = { coverId: GARAGE_COVERS[0].id, styleName: GARAGE_STYLES[0].name };

export function garageAppearanceScope(userId?: string | null, tenantId?: string | null): string | null {
  if (!userId || !tenantId) return null;
  return `torqueshed:profile:appearance:v2:${encodeURIComponent(userId)}:${encodeURIComponent(tenantId)}`;
}

export function readGarageAppearance(storage: BrowserStorage, scope: string | null): GarageAppearance {
  if (!scope) return { ...DEFAULT_GARAGE_APPEARANCE };
  try {
    const input: unknown = JSON.parse(storage.getItem(scope) ?? 'null');
    if (!input || typeof input !== 'object') return { ...DEFAULT_GARAGE_APPEARANCE };
    const record = input as Record<string, unknown>;
    return {
      coverId: GARAGE_COVERS.find(cover => cover.id === record.coverId)?.id ?? DEFAULT_GARAGE_APPEARANCE.coverId,
      styleName: GARAGE_STYLES.find(style => style.name === record.styleName)?.name ?? DEFAULT_GARAGE_APPEARANCE.styleName,
    };
  } catch { return { ...DEFAULT_GARAGE_APPEARANCE }; }
}

export function saveGarageAppearance(storage: BrowserStorage, scope: string | null, appearance: GarageAppearance): boolean {
  if (!scope || !GARAGE_COVERS.some(cover => cover.id === appearance.coverId) || !GARAGE_STYLES.some(style => style.name === appearance.styleName)) return false;
  try { storage.setItem(scope, JSON.stringify(appearance)); return true; }
  catch { return false; }
}

// Only an opaque native vehicle reference is kept on this browser. Never cache vehicle data.
const featuredKey=(scope:string)=>scope+':featured-vehicle:v1';
const validVehicleId=(id:unknown):id is string=>typeof id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
export function readFeaturedVehicle(storage:BrowserStorage,scope:string|null):string|null{
  if(!scope)return null;try{const id=storage.getItem(featuredKey(scope));return validVehicleId(id)?id:null;}catch{return null;}
}
export function saveFeaturedVehicle(storage:BrowserStorage,scope:string|null,id:string|null):boolean{
  if(!scope||id!==null&&!validVehicleId(id))return false;try{storage.setItem(featuredKey(scope),id??'');return true;}catch{return false;}
}

// Each owned vehicle can have its own local editorial treatment; no native records or photos are cached.
const vehicleCoverKey=(scope:string,id:string)=>scope+':vehicle-cover:v1:'+id;
export function readVehicleCover(storage:BrowserStorage,scope:string|null,id:string):GarageAppearance|null{
 if(!scope||!validVehicleId(id))return null;try{const raw=JSON.parse(storage.getItem(vehicleCoverKey(scope,id))??'null');if(!raw||!GARAGE_COVERS.some(c=>c.id===raw.coverId)||!GARAGE_STYLES.some(s=>s.name===raw.styleName))return null;return {coverId:raw.coverId,styleName:raw.styleName};}catch{return null;}
}
export function saveVehicleCover(storage:BrowserStorage,scope:string|null,id:string,appearance:GarageAppearance|null):boolean{
 if(!scope||!validVehicleId(id)||appearance&&(!GARAGE_COVERS.some(c=>c.id===appearance.coverId)||!GARAGE_STYLES.some(s=>s.name===appearance.styleName)))return false;try{storage.setItem(vehicleCoverKey(scope,id),JSON.stringify(appearance));return true;}catch{return false;}
}
