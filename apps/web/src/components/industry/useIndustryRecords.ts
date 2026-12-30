'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getActiveTenantId, industryOperationsApi, type IndustryCreate, type IndustryPatch,
  type IndustryRecord, type IndustrySlug } from '@/lib/auth';
import { assertUniqueConsignmentStockPage } from './consignment-stock-page';

export type { IndustryData, IndustryRecord } from '@/lib/auth';

function message(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'error' in error && typeof error.error === 'string') return error.error;
  return 'Could not confirm the operation. Refresh before retrying.';
}

export function useIndustryRecords(slug: IndustrySlug, tenantId: string, canWrite: boolean) {
  const [records, setRecords] = useState<IndustryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [mutationError, setMutationError] = useState('');
  const [revision, setRevision] = useState(0);
  const [ready, setReady] = useState(false);
  const [canManage, setCanManage] = useState(false);
  const [consignmentSplitCohort,setConsignmentSplitCohort]=useState(false);
  const [consignmentDonationBatch,setConsignmentDonationBatch]=useState(false);
  const [consignmentPayoutApproval,setConsignmentPayoutApproval]=useState(false);
  const [consignmentPosReconciliation,setConsignmentPosReconciliation]=useState(false);
  const [consignmentLocationCount,setConsignmentLocationCount]=useState(false);
  const [consignmentOwnedIntake,setConsignmentOwnedIntake]=useState(false);
  const [consignmentPricingReview,setConsignmentPricingReview]=useState(false);
  const writing = useRef(false);
  const selected = () => getActiveTenantId() === tenantId;
  const reload = useCallback(() => {
    if (writing.current) return;
    setReady(false);
    setMutationError('');
    setLoading(true);
    setRevision(current => current + 1);
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setRecords([]); setReady(false); setCanManage(false); setConsignmentPricingReview(false); setConsignmentOwnedIntake(false); setConsignmentLocationCount(false); setConsignmentPosReconciliation(false); setConsignmentPayoutApproval(false); setConsignmentDonationBatch(false); setConsignmentSplitCohort(false); setLoading(true); setError('');
    async function load() {
      if (getActiveTenantId() !== tenantId) throw new Error('Select this organization to view its workspace.');
      const all = new Map<string, IndustryRecord>();
      let after: string | undefined;
      const seenCursors = new Set<string>();
      let manager: boolean | undefined,pricing: boolean | undefined,owned: boolean | undefined,locationCount:boolean|undefined,posReconciliation:boolean|undefined,payoutApproval:boolean|undefined,donationBatch:boolean|undefined,splitCohort:boolean|undefined;
      do {
        const page = await industryOperationsApi.list(slug, tenantId, after, controller.signal);
        if (!active) return;
        const pageManager = page.capabilities?.manager === true;
        if (manager !== undefined && manager !== pageManager) {
          throw new Error('Workspace permissions changed. Refresh to load the current records.');
        }
        manager = pageManager;
        const pagePricing=slug==='consignment'&&pageManager&&page.capabilities?.consignmentPricingReview===true;
        if(pricing!==undefined&&pricing!==pagePricing)throw new Error('Workspace pricing readiness changed. Refresh to review current records.');
        pricing=pagePricing;
        const pageOwned=slug==='consignment'&&pageManager&&page.capabilities?.consignmentOwnedIntake===true;
        if(owned!==undefined&&owned!==pageOwned)throw new Error('Workspace intake readiness changed. Refresh to review current records.');
        owned=pageOwned;
        const pageLocation=slug==='consignment'&&pageManager&&page.capabilities?.consignmentLocationCount===true;
        if(locationCount!==undefined&&locationCount!==pageLocation)throw new Error('Location count readiness changed. Refresh.');
        locationCount=pageLocation;
        const pageReconciliation=slug==='consignment'&&pageManager&&page.capabilities?.consignmentPosReconciliation===true;
        if(posReconciliation!==undefined&&posReconciliation!==pageReconciliation)throw new Error('POS reconciliation readiness changed. Refresh.');
        posReconciliation=pageReconciliation;
        const pagePayout=slug==='consignment'&&pageManager&&page.capabilities?.consignmentPayoutApproval===true;
        if(payoutApproval!==undefined&&payoutApproval!==pagePayout)throw new Error('Payout approval readiness changed. Refresh.');
        payoutApproval=pagePayout;
        const pageDonation=slug==='consignment'&&pageManager&&page.capabilities?.consignmentDonationBatch===true;
        if(donationBatch!==undefined&&donationBatch!==pageDonation)throw new Error('Donation batch readiness changed. Refresh.');
        donationBatch=pageDonation;
        const pageSplit=slug==='consignment'&&pageManager&&page.capabilities?.consignmentSplitCohort===true;
        if(splitCohort!==undefined&&splitCohort!==pageSplit)throw new Error('Split cohort readiness changed. Refresh.');splitCohort=pageSplit;
        if (getActiveTenantId() !== tenantId || page.records.some(row => row.tenantId !== tenantId)) {
          throw new Error('Organization changed. Reopen the workspace.');
        }
        if (slug === 'consignment') assertUniqueConsignmentStockPage(all, page.records);
        for (const row of page.records) all.set(row.id, row);
        if (page.nextCursor != null) {
          if (typeof page.nextCursor !== 'string' || !page.nextCursor.trim() || seenCursors.has(page.nextCursor)) {
            throw new Error('Could not finish loading all records. Refresh to try again.');
          }
          seenCursors.add(page.nextCursor);
        }
        after = page.nextCursor ?? undefined;
      } while (after);
      setRecords([...all.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
      setCanManage(manager === true);
      setConsignmentPricingReview(pricing===true);
      setConsignmentOwnedIntake(owned===true);
      setConsignmentLocationCount(locationCount===true);
      setConsignmentPosReconciliation(posReconciliation===true);
      setConsignmentPayoutApproval(payoutApproval===true);
      setConsignmentDonationBatch(donationBatch===true);
      setConsignmentSplitCohort(splitCohort===true);
      setReady(true);
    }
    void load().catch(err => { if (active) setError(message(err)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; controller.abort(); };
  }, [slug, tenantId, revision]);

  async function mutate(run: () => Promise<IndustryRecord>) {
    if (!canWrite || !ready || writing.current || !selected()) {
      throw new Error('This workspace is not ready for changes. Refresh or reselect the organization.');
    }
    writing.current = true;
    setWorking(true);
    setMutationError('');
    try {
      const saved = await run();
      if (!selected() || saved.tenantId !== tenantId) throw new Error('Organization changed. Reopen the workspace.');
      setRecords(rows => [saved, ...rows.filter(row => row.id !== saved.id)]);
      return saved;
    } catch (err) {
      const code = err && typeof err === 'object' && 'code' in err ? err.code : undefined;
      if (code === 'INDUSTRY_VERSION_CONFLICT' || !(err && typeof err === 'object' && 'status' in err)) setReady(false);
      const detail = message(err);
      setMutationError(detail);
      throw new Error(detail,{cause:err});
    } finally { writing.current = false; setWorking(false); }
  }

  async function create(input: IndustryCreate, verify?: (saved:IndustryRecord)=>boolean) {
    return mutate(async () => {
      const saved=await industryOperationsApi.create(slug, tenantId, input);
      if(verify&&!verify(saved))throw new Error('The exact saved record could not be verified. Refresh before trying again.');
      return saved;
    });
  }
  async function update(record: IndustryRecord, input: IndustryPatch, verify?: (saved:IndustryRecord)=>boolean) {
    if (record.tenantId !== tenantId) throw new Error('Record does not belong to this organization.');
    return mutate(async () => {
      const saved=await industryOperationsApi.patch(slug, tenantId, record.id, { ...input, expectedVersion: record.version });
      if(verify&&!verify(saved))throw new Error('The exact saved record could not be verified. Refresh before trying again.');
      return saved;
    });
  }
  return { records, loading, error, mutationError, working, canManage,consignmentPricingReview,consignmentOwnedIntake,consignmentLocationCount,consignmentPosReconciliation,consignmentPayoutApproval,consignmentDonationBatch,consignmentSplitCohort, refreshRequired: !loading && !error && !ready, reload, create, update };
}
