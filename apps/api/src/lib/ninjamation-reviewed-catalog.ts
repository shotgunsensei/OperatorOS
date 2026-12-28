import {createHash} from 'node:crypto';
import {z} from 'zod';
import {normalizeCatalogSnapshot,NINJAMATION_REPOSITORY,NINJAMATION_REPOSITORY_BRANCH,NINJAMATION_PHASE36_CATALOG_COMMIT} from './ninjamation-phase36.js';

// Release-owned evidence. No environment, browser, tenant or sync payload can
// add a reviewed entry. The sole entry is the actual owner-reviewed exact
// canonical-main source, SNAP-20261227-INV-01. Keep other catalog rows unreviewed.
export const reviewedPlatformCatalog:readonly unknown[]=Object.freeze([Object.freeze({
 repository:NINJAMATION_REPOSITORY,branch:NINJAMATION_REPOSITORY_BRANCH,
 commit:'9abc598855ef8e018ac1b1513f76fa29fb4f267c',path:'packs/reviewed/read-only/pack5_inventory_health.ps1',
 blob:'678d3012ec862b5845e2a0e8599b5d6e4ae1f91e',contentSha256:'74886f8880804b17113a4098efd62e9f475796b6f78f4f635fc2687d30c8cf5d',
 content:"<#\nPack 5: Inventory & Health Monitoring, hardened candidate (not approved).\nAdapted from shotgunsensei/AutomationPacks, pinned source described in README.md.\nModified to minimize collection and avoid writes or external contact.\nSPDX-License-Identifier: Apache-2.0\n#>\n[CmdletBinding()]\nparam()\n\n$os = [ordered]@{ status = 'unavailable'; version = $null; build = $null; memoryAvailablePercent = $null }\n$disk = [ordered]@{ status = 'unavailable'; volumeCount = $null; measuredCount = $null; under10PercentFreeCount = $null }\ntry {\n    $record = Get-CimInstance -ClassName Win32_OperatingSystem -Property Version,BuildNumber,FreePhysicalMemory,TotalVisibleMemorySize -ErrorAction Stop\n    if ($record -and $null -ne $record.FreePhysicalMemory -and $record.Version -match '^\\d+(\\.\\d+){1,3}$' -and $record.BuildNumber -match '^\\d+$' -and $record.TotalVisibleMemorySize -gt 0 -and $record.FreePhysicalMemory -ge 0 -and $record.FreePhysicalMemory -le $record.TotalVisibleMemorySize) {\n        $os.status = 'measured'\n        $os.version = [string]$record.Version\n        $os.build = [string]$record.BuildNumber\n        $os.memoryAvailablePercent = [math]::Round(100.0 * $record.FreePhysicalMemory / $record.TotalVisibleMemorySize, 1)\n    }\n} catch { $os.status = 'unavailable' }\ntry {\n    $volumes = @(Get-CimInstance -ClassName Win32_LogicalDisk -Filter 'DriveType=3' -Property Size,FreeSpace -ErrorAction Stop)\n    $measured = 0\n    $low = 0\n    foreach ($volume in $volumes) {\n        if ($null -ne $volume.FreeSpace -and $volume.Size -gt 0 -and $volume.FreeSpace -ge 0 -and $volume.FreeSpace -le $volume.Size) {\n            $measured += 1\n            if ((100.0 * $volume.FreeSpace / $volume.Size) -lt 10) { $low += 1 }\n        }\n    }\n    $disk.volumeCount = $volumes.Count\n    $disk.measuredCount = $measured\n    $disk.under10PercentFreeCount = $low\n    $disk.status = if ($measured -eq 0) { 'unavailable' } elseif ($measured -lt $volumes.Count) { 'partial' } else { 'measured' }\n} catch { $disk.status = 'unavailable' }\n[ordered]@{ schemaVersion = 1; os = $os; fixedVolumes = $disk } | ConvertTo-Json -Depth 4 -Compress\n",
 review:Object.freeze({reference:'SNAP-20261227-INV-01',reviewer:'John T. Williams Jr.',reviewedAt:'2026-12-28T00:05:00Z',
  license:'Apache-2.0',firstParty:true,redistributionApproved:true,decision:'approved',riskTier:'low',readOnlyIntent:true})
})]);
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
