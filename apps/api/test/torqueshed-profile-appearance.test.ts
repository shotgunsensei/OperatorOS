import assert from 'node:assert/strict';
import test from 'node:test';
import { garageAppearanceScope, readGarageAppearance, saveGarageAppearance, readFeaturedVehicle, saveFeaturedVehicle, GARAGE_COVERS, GARAGE_STYLES } from '../../web/src/components/module-shells/torqueshed-profile-appearance.js';

function memoryStorage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
}

test('garage appearance is local and bound to exact signed-in identity and organization', () => {
  const storage = memoryStorage();
  const first = garageAppearanceScope('owner-a', 'tenant-a');
  const otherPerson = garageAppearanceScope('owner-b', 'tenant-a');
  const otherGarage = garageAppearanceScope('owner-a', 'tenant-b');
  assert.ok(first && otherPerson && otherGarage);
  assert.equal(new Set([first, otherPerson, otherGarage]).size, 3);
  assert.equal(saveGarageAppearance(storage, first, { coverId: 'classic', styleName: 'Redline' }), true);
  assert.deepEqual(readGarageAppearance(storage, first), { coverId: 'classic', styleName: 'Redline' });
  assert.deepEqual(readGarageAppearance(storage, otherPerson), { coverId: 'shop', styleName: 'Apex' });
  assert.deepEqual(readGarageAppearance(storage, otherGarage), { coverId: 'shop', styleName: 'Apex' });
  assert.equal(garageAppearanceScope('owner-a', ''), null);
  assert.equal(saveGarageAppearance(storage, null, { coverId: 'detail', styleName: 'Redline' }), false);
});

test('unexpected stored choices, older unscoped preferences and unavailable storage do not bleed across profiles', () => {
  const storage = memoryStorage();
  const scope = garageAppearanceScope('owner-a', 'tenant-a')!;
  storage.setItem('torqueshed:profile:garage-cover:v1', 'detail');
  storage.setItem('torqueshed:profile:garage-style:v1', 'Redline');
  assert.deepEqual(readGarageAppearance(storage, scope), { coverId: 'shop', styleName: 'Apex' });
  storage.setItem(scope, JSON.stringify({ coverId: 'unknown', styleName: 'Redline' }));
  assert.deepEqual(readGarageAppearance(storage, scope), { coverId: 'shop', styleName: 'Redline' });
  storage.setItem(scope, '{bad json');
  assert.deepEqual(readGarageAppearance(storage, scope), { coverId: 'shop', styleName: 'Apex' });
  const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  assert.deepEqual(readGarageAppearance(blocked, scope), { coverId: 'shop', styleName: 'Apex' });
  assert.equal(saveGarageAppearance(blocked, scope, { coverId: 'detail', styleName: 'Redline' }), false);
});

test('cover and accent options are distinct and contain only local approved media', () => {
  assert.equal(GARAGE_COVERS.length, 5);
  assert.equal(GARAGE_STYLES.length, 6);
  assert.equal(new Set(GARAGE_COVERS.map(cover => cover.id)).size, 5);
  assert.equal(new Set(GARAGE_STYLES.map(style => style.name)).size, 6);
  assert.ok(GARAGE_COVERS.every(cover => /^\/app-brand\/torqueshed-[a-z-]+\.webp$/.test(cover.image)));
});


test('featured ride preference retains only an opaque exact account/tenant native vehicle ID',()=>{
 const storage=memoryStorage(),owner=garageAppearanceScope('owner-a','tenant-a'),other=garageAppearanceScope('owner-b','tenant-a'),otherTenant=garageAppearanceScope('owner-a','tenant-b');
 const id='12345678-1234-1234-1234-123456789abc';
 assert.equal(saveFeaturedVehicle(storage,owner,id),true);assert.equal(readFeaturedVehicle(storage,owner),id);
 assert.equal(readFeaturedVehicle(storage,other),null);assert.equal(readFeaturedVehicle(storage,otherTenant),null);
 assert.equal(saveFeaturedVehicle(storage,owner,'https://untrusted.example/vehicle'),false);assert.equal(readFeaturedVehicle(storage,owner),id);
 assert.equal(saveFeaturedVehicle(storage,null,id),false);assert.equal(saveFeaturedVehicle(storage,owner,null),true);assert.equal(readFeaturedVehicle(storage,owner),null);
});
