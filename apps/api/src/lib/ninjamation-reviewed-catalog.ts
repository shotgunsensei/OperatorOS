import { createHash } from 'node:crypto';
import { NINJAMATION_REPOSITORY, NINJAMATION_REPOSITORY_BRANCH } from './ninjamation-phase36.js';

export type ReviewedCatalogRelease = Readonly<{
  repository: typeof NINJAMATION_REPOSITORY;
  branch: typeof NINJAMATION_REPOSITORY_BRANCH;
  commit: string;
  path: string;
  blob: string;
  /** SHA-256 of the normalized text stored and served by OperatorOS. */
  sha256: string;
  /** Reference to review performed outside Script Ops and independently approved. */
  reviewRef: string;
}>;

// Intentionally empty: this branch does not approve any upstream script.
export const REVIEWED_AUTOMATION_PACKS: readonly ReviewedCatalogRelease[] = Object.freeze([]);

export type CatalogVersionProof = Readonly<{
  /** Server-derived fields from one exact tenant-scoped current version; never request data. */
  source: string;
  repository: string | null;
  branch: string | null;
  scriptPath: string | null;
  versionCommit: string | null;
  versionBlob: string | null;
  versionSha256: string;
  versionContent: string;
  syncState: string;
  status: string;
  criticalCount: number;
}>;

/** Classifies exact, independently reviewed producer bytes. It does not authorize access or execution. */
export function reviewedCatalogRelease(
  current: CatalogVersionProof,
  manifest: readonly ReviewedCatalogRelease[] = REVIEWED_AUTOMATION_PACKS,
): ReviewedCatalogRelease | null {
  if (
    current.source !== 'catalog_import' || current.repository !== NINJAMATION_REPOSITORY ||
    current.branch !== NINJAMATION_REPOSITORY_BRANCH ||
    current.syncState !== 'active' || !['draft', 'review', 'approved'].includes(current.status) ||
    current.criticalCount !== 0 || !current.scriptPath ||
    !current.versionCommit || !/^[a-f0-9]{40}$/u.test(current.versionCommit) ||
    !current.versionBlob || !/^[a-f0-9]{40}$/u.test(current.versionBlob) ||
    !/^[a-f0-9]{64}$/u.test(current.versionSha256)
  ) return null;

  const matches = manifest.filter(entry => (
    entry.repository === current.repository && entry.branch === current.branch &&
    entry.commit === current.versionCommit && entry.path === current.scriptPath &&
    entry.blob === current.versionBlob && entry.sha256 === current.versionSha256
  ));
  if (matches.length !== 1 || !matches[0]?.reviewRef.trim()) return null;
  const actualHash = createHash('sha256').update(current.versionContent, 'utf8').digest('hex');
  return actualHash === current.versionSha256 ? matches[0] : null;
}
