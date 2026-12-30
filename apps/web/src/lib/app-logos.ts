/** Canonical compact app identities for launcher and in-app chrome. */
export interface AppIdentity {
  src: string;
  /** Shared premium compact mark; original identity remains available as a fallback. */
  compact: string;
  accent: string;
  canvas: string;
  stroke: string;
  /** Full-width original spot artwork, not a stretched launcher icon. */
  artwork: string;
  /** Editorial art for app entry and discovery, not instruction or screenshots. */
  hero: string;
  thumbnail: string;
  secondary: string;
  displayFont: string;
  motif: string;
}

const displayFonts = {
  technical: "'Cascadia Code', 'SFMono-Regular', Consolas, monospace",
  humanist: "'Segoe UI', Optima, system-ui, sans-serif",
  grotesk: "Inter, 'Helvetica Neue', Arial, sans-serif",
  editorial: "Georgia, 'Times New Roman', serif",
  compressed: "'Arial Narrow', 'Aptos Narrow', 'Roboto Condensed', system-ui, sans-serif",
  rounded: "ui-rounded, 'Trebuchet MS', system-ui, sans-serif",
} as const;

const editorialMarks = new Set([
  'brandforgeos',
  'callcommand-ai',
  'faultlinelab',
  'ninja-launch-kit',
  'snapproofos',
  'studyforge-ai',
  'torqueshed',
  'calculator',
  'church-ops',
  'consignment',
  'documents',
  'fieldnode',
  'food-truck-ops',
  'hoa-property-management',
  'kage',
  'lunch-break',
  'neon-racer',
  'ninja-daw',
  'notes',
  'officeexit',
  'outcall',
  'permit-warranty',
  'pet-service-manager',
  'roaming-garden',
  'scrapshift',
  'sheets',
  'vendortrust',
]);

const identity = (accent: string, canvas: string, src: string,
  key: string, secondary: string, face: keyof typeof displayFonts, motif: string): AppIdentity =>
  Object.freeze({ accent, canvas, src: editorialMarks.has(key) ? '/app-brand/' + key + '-mark.svg' : src,
    compact: '/app-brand/' + key + '-mark.svg', stroke: accent + '70', artwork: '/app-art/' + key + '.svg',
    hero: '/app-brand/' + key + '-hero.webp', thumbnail: '/app-brand/' + key + '-thumbnail.webp',
    secondary, displayFont: displayFonts[face], motif });

export const APP_IDENTITIES: Readonly<Record<string, AppIdentity>> = Object.freeze({
  "operatoros": identity('#51e7ff', '#111a31', '/brand/operatoros-mark.png', 'operatoros', '#8e8cff', 'technical', 'orbit'),
  "tradeflowkit": identity('#62b5ff', '#102842', '/app-logos/tradeflowkit.png', 'tradeflowkit', '#65dfbe', 'humanist', 'weave'),
  "pulsedesk": identity('#ff867e', '#38233d', '/app-logos/pulsedesk.png', 'pulsedesk', '#cfa1ec', 'grotesk', 'pulse'),
  "techdeck": identity('#5cefd6', '#0f323c', '/app-logos/techdeck.png', 'techdeck', '#9dc4ff', 'technical', 'circuit'),
  "torqueshed": identity('#ffaf57', '#382720', '/app-logos/torqueshed.png', 'torqueshed', '#f0d788', 'compressed', 'tread'),
  "faultlinelab": identity('#e6b3ff', '#362448', '/app-logos/faultlinelab.png', 'faultlinelab', '#f1a0b2', 'technical', 'contour'),
  "snapproofos": identity('#8de6ae', '#123630', '/app-logos/snapproofos.png', 'snapproofos', '#91c3ff', 'humanist', 'scan'),
  "ninjamation": identity('#fda2c8', '#3f243c', '/app-logos/ninjamation.png', 'ninjamation', '#cc97ff', 'technical', 'signal'),
  "ninja-pool-hall": identity('#75efb7', '#103a31', '/app-logos/ninja-pool-hall.svg', 'ninja-pool-hall', '#efc379', 'editorial', 'orbit'),
  "brandforgeos": identity('#fbb677', '#3e2541', '/app-logos/brandforgeos.svg', 'brandforgeos', '#bfa0ff', 'editorial', 'tread'),
  "studyforge-ai": identity('#b0b5ff', '#202853', '/app-logos/studyforge-ai.svg', 'studyforge-ai', '#8fdadf', 'editorial', 'weave'),
  "ninja-launch-kit": identity('#a8f58d', '#213b2c', '/app-logos/ninja-launch-kit.svg', 'ninja-launch-kit', '#8ed3bf', 'technical', 'signal'),
  "callcommand-ai": identity('#8badff', '#202a56', '/app-logos/callcommand-ai.svg', 'callcommand-ai', '#86e8d9', 'humanist', 'pulse'),
  "outcall": identity('#f9ad72', '#482537', '/app-logos/outcall.svg', 'outcall', '#f3c88e', 'compressed', 'signal'),
  "fieldnode": identity('#8beb81', '#193424', '/app-logos/fieldnode.svg', 'fieldnode', '#e5ce84', 'technical', 'circuit'),
  "church-ops": identity('#f2c884', '#34273e', '/app-logos/church-ops.svg', 'church-ops', '#d69295', 'editorial', 'arch'),
  "consignment": identity('#ffd18a', '#422d2a', '/app-logos/consignment.svg', 'consignment', '#d994ae', 'editorial', 'weave'),
  "permit-warranty": identity('#f4b661', '#342d21', '/app-logos/permit-warranty.svg', 'permit-warranty', '#93c4be', 'technical', 'circuit'),
  "food-truck-ops": identity('#ffb39c', '#432629', '/app-logos/food-truck-ops.svg', 'food-truck-ops', '#f1c36f', 'compressed', 'tread'),
  "hoa-property-management": identity('#9de7af', '#20392e', '/app-logos/hoa-property-management.svg', 'hoa-property-management', '#deb77f', 'humanist', 'contour'),
  "pet-service-manager": identity('#f5b8ec', '#3e2a48', '/app-logos/pet-service-manager.svg', 'pet-service-manager', '#9bcfc5', 'rounded', 'orbit'),
  "officeexit": identity('#86dfd8', '#123738', '/app-logos/officeexit.svg', 'officeexit', '#d0d99b', 'grotesk', 'weave'),
  "vendortrust": identity('#a6bcff', '#29345b', '/app-logos/vendortrust.svg', 'vendortrust', '#89d1c3', 'editorial', 'scan'),
  "documents": identity('#83c8ff', '#1c3550', '/app-logos/documents.svg', 'documents', '#9fe0ee', 'editorial', 'weave'),
  "sheets": identity('#7ce3b4', '#173c36', '/app-logos/sheets.svg', 'sheets', '#bad78a', 'technical', 'circuit'),
  "notes": identity('#f8d67e', '#413725', '/app-logos/notes.svg', 'notes', '#f5ad86', 'humanist', 'contour'),
  "calculator": identity('#cab3ff', '#332c51', '/app-logos/calculator.svg', 'calculator', '#91cbe9', 'technical', 'scan'),
  "lunch-break": identity('#c2ed77', '#293721', '/app-logos/lunch-break.svg', 'lunch-break', '#f6b482', 'rounded', 'orbit'),
  "scrapshift": identity('#ffb66d', '#422b24', '/app-logos/scrapshift.svg', 'scrapshift', '#a9bb9d', 'compressed', 'tread'),
  "roaming-garden": identity('#a8eb9d', '#263925', '/app-logos/roaming-garden.svg', 'roaming-garden', '#f0d397', 'editorial', 'contour'),
  "neon-racer": identity('#f689ed', '#2c2251', '/app-logos/neon-racer.svg', 'neon-racer', '#80ddf3', 'compressed', 'pulse'),
  "ninja-daw": identity('#a3bfff', '#222238', '/app-brand/ninja-daw-mark.svg', 'ninja-daw', '#eeb6e3', 'technical', 'pulse'),
  "shadow-ducks": identity('#ffb078', '#10142b', '/app-logos/shadow-ducks.png', 'shadow-ducks', '#6ce2d0', 'compressed', 'signal'),
  "kage": identity('#ffa6a0', '#471e32', '/app-logos/kage.svg', 'kage', '#d6b8da', 'compressed', 'signal'),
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
