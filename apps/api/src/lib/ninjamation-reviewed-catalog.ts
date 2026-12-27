import {createHash} from 'node:crypto';
import {z} from 'zod';
import {normalizeCatalogSnapshot,NINJAMATION_REPOSITORY,NINJAMATION_REPOSITORY_BRANCH,NINJAMATION_PHASE36_CATALOG_COMMIT} from './ninjamation-phase36.js';

// Release-owned evidence. No environment, browser, tenant or sync payload can
// add a reviewed entry. Leave empty until actual code/license review is recorded.
export const reviewedPlatformCatalog:readonly unknown[]=Object.freeze([]);
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const manifestRow=z.object({repository:z.literal(NINJAMATION_REPOSITORY),branch:z.literal(NINJAMATION_REPOSITORY_BRANCH),
  commit:z.literal(NINJAMATION_PHASE36_CATALOG_COMMIT),path:z.string().regex(/^packs\/[a-zA-Z0-9_/-]+\.(?:ps1|cmd|bat|py|sh)$/).max(600),
  blob:z.string().regex(/^[a-f0-9]{40}$/),content:z.string().min(1).max(100000),contentSha256:digest,
  review:z.object({reference:z.string().regex(/^[A-Za-z0-9._:/-]{3,100}$/),reviewer:z.string().min(3).max(100),
    reviewedAt:z.string().datetime(),license:z.literal('Apache-2.0'),firstParty:z.literal(true),redistributionApproved:z.literal(true),
    decision:z.literal('approved'),riskTier:z.literal('low'),readOnlyIntent:z.literal(true)}).strict()}).strict();
export const adoptionInput=z.object({manifestDigest:digest,confirmed:z.literal(true)}).strict();
export function resolveReviewedCatalog(entries:readonly unknown[]=reviewedPlatformCatalog){
  if(entries.length>100)return [];
  const result=[];
  const paths=new Set<string>();
  for(const raw of entries){
    const parsed=manifestRow.safeParse(raw);if(!parsed.success)return [];
    const row=parsed.data,bytes=Buffer.from(row.content,'utf8');
    if(paths.has(row.path)||bytes.length>100000||createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')!==row.blob)return [];
    paths.add(row.path);
    try{
      const normalized=normalizeCatalogSnapshot({repository:row.repository,branch:row.branch,commit:row.commit,
        entries:[{path:row.path,type:'blob',sha:row.blob,content:row.content}]});
      const script=normalized.scripts[0];
      // This first catalog slice is limited to zero-finding scripts only. A
      // human review is necessary even when every deterministic check passes.
      if(normalized.scripts.length!==1||script.contentSha256!==row.contentSha256||script.staticAnalysis.findingCount!==0)return [];
      const evidence={repository:row.repository,branch:row.branch,commit:row.commit,path:row.path,blob:row.blob,contentSha256:row.contentSha256,review:row.review};
      const manifestDigest=createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
      result.push({script,evidence,manifestDigest});
    }catch{return [];}
  }
  return result;
}
