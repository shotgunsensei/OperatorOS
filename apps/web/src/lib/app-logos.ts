/** Canonical compact app identities for launcher and in-app chrome. */
export interface AppIdentity {
  src: string;
  accent: string;
  canvas: string;
  stroke: string;
}

const identity = (accent: string, canvas: string, src: string): AppIdentity =>
  Object.freeze({ accent, canvas, src, stroke: accent + '70' });

export const APP_IDENTITIES: Readonly<Record<string, AppIdentity>> = Object.freeze({
  "operatoros": identity('#51e7ff', '#111a31', '/brand/operatoros-mark.png'),
  "tradeflowkit": identity('#62b5ff', '#102842', '/app-logos/tradeflowkit.png'),
  "pulsedesk": identity('#ff867e', '#38233d', '/app-logos/pulsedesk.png'),
  "techdeck": identity('#5cefd6', '#0f323c', '/app-logos/techdeck.png'),
  "torqueshed": identity('#ffaf57', '#382720', '/app-logos/torqueshed.png'),
  "faultlinelab": identity('#e6b3ff', '#362448', '/app-logos/faultlinelab.png'),
  "snapproofos": identity('#8de6ae', '#123630', '/app-logos/snapproofos.png'),
  "ninjamation": identity('#fda2c8', '#3f243c', '/app-logos/ninjamation.png'),
  "ninja-pool-hall": identity('#75efb7', '#103a31', '/app-logos/ninja-pool-hall.svg'),
  "brandforgeos": identity('#fbb677', '#3e2541', '/app-logos/brandforgeos.svg'),
  "studyforge-ai": identity('#b0b5ff', '#202853', '/app-logos/studyforge-ai.svg'),
  "ninja-launch-kit": identity('#a8f58d', '#213b2c', '/app-logos/ninja-launch-kit.svg'),
  "callcommand-ai": identity('#8badff', '#202a56', '/app-logos/callcommand-ai.svg'),
  "outcall": identity('#f9ad72', '#482537', '/app-logos/outcall.svg'),
  "fieldnode": identity('#8beb81', '#193424', '/app-logos/fieldnode.svg'),
  "church-ops": identity('#f2c884', '#34273e', '/app-logos/church-ops.svg'),
  "consignment": identity('#ffd18a', '#422d2a', '/app-logos/consignment.svg'),
  "permit-warranty": identity('#f4b661', '#342d21', '/app-logos/permit-warranty.svg'),
  "food-truck-ops": identity('#ffb39c', '#432629', '/app-logos/food-truck-ops.svg'),
  "hoa-property-management": identity('#9de7af', '#20392e', '/app-logos/hoa-property-management.svg'),
  "pet-service-manager": identity('#f5b8ec', '#3e2a48', '/app-logos/pet-service-manager.svg'),
  "officeexit": identity('#86dfd8', '#123738', '/app-logos/officeexit.svg'),
  "vendortrust": identity('#a6bcff', '#29345b', '/app-logos/vendortrust.svg'),
  "documents": identity('#83c8ff', '#1c3550', '/app-logos/documents.svg'),
  "sheets": identity('#7ce3b4', '#173c36', '/app-logos/sheets.svg'),
  "notes": identity('#f8d67e', '#413725', '/app-logos/notes.svg'),
  "calculator": identity('#cab3ff', '#332c51', '/app-logos/calculator.svg'),
  "lunch-break": identity('#c2ed77', '#293721', '/app-logos/lunch-break.svg'),
  "scrapshift": identity('#ffb66d', '#422b24', '/app-logos/scrapshift.svg'),
  "roaming-garden": identity('#a8eb9d', '#263925', '/app-logos/roaming-garden.svg'),
  "neon-racer": identity('#f689ed', '#2c2251', '/app-logos/neon-racer.svg'),
  "kage": identity('#ffa6a0', '#471e32', '/app-logos/kage.svg'),
});

const APP_IDENTITY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  'pool-hall': 'ninja-pool-hall',
  'operator-pool-hall': 'ninja-pool-hall',
  'office-exit': 'officeexit',
  'vendor-trust': 'vendortrust',
});

export function getAppIdentity(key: string | null | undefined): AppIdentity | undefined {
  if (!key) return undefined;
  const name = Object.hasOwn(APP_IDENTITY_ALIASES, key) ? APP_IDENTITY_ALIASES[key] : key;
  return Object.hasOwn(APP_IDENTITIES, name) ? APP_IDENTITIES[name] : undefined;
}

/** Historical icon-key API, kept for the catalog and older callers. */
export const APP_LOGO_BY_ICON_KEY: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(Object.entries(APP_IDENTITIES).map(([key, app]) => [key, app.src])),
);
export function getAppLogoSrc(iconKey: string | null | undefined): string | undefined {
  return getAppIdentity(iconKey)?.src;
}

/** Last resort for unregistered or unavailable artwork. */
export function monogram(name: string): string {
  const caps = name.match(/[A-Z]/g) ?? [];
  if (caps.length >= 2) return (caps[0] + caps[1]).toUpperCase();
  return name.replace(/[^A-Za-z]/g, '').slice(0, 2).toUpperCase() || '?';
}

export const WORKSPACE_START_APPS = [
  ['documents', 'Documents'],
  ['sheets', 'Spreadsheets'],
  ['notes', 'Notes'],
  ['calculator', 'Calculator'],
] as const;
