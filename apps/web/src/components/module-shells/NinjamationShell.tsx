'use client';

import CoreSuiteSection from './CoreSuiteSection';
import ScriptOpsNativeDownloadHistory from './ScriptOpsNativeDownloadHistory';
import {ScriptOpsReviewedCatalog} from './ScriptOpsReviewedCatalog';
import {ScriptOpsRunbookReceipt} from './ScriptOpsRunbookReceipt';
import {ScriptOpsRevisionComparison} from './ScriptOpsRevisionComparison';
import {ScriptOpsLocalFileCheck} from './ScriptOpsLocalFileCheck';
import {ScriptOpsReviewWorksheet} from './ScriptOpsReviewWorksheet';
import {ScriptOpsIndependentBatch} from './ScriptOpsIndependentBatch';
import {ScriptOpsAdaptation,ScriptOpsDraftEditor,ScriptOpsAdaptationLineage} from './ScriptOpsAdaptation';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Clipboard,
  Code2,
  Download,
  FileClock,
  FileCode2,
  Filter,
  GitBranch,
  Heart,
  History,
  Loader2,
  LockKeyhole,
  Plus,
  RefreshCw,
  Save,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Star,
  TerminalSquare,
  UserRound,
  Users,
  XCircle,
} from 'lucide-react';
import { getActiveTenantId,moduleShellApi } from '@/lib/auth';
import {reviewedScriptIdentity,verifyReviewedScriptBlob,buildReviewedScriptHandoff,safeScriptHandoffFilename} from '@/lib/scriptops-reviewed-download';
import {useAuth} from '@/components/AuthProvider';
import { useModuleDeepLinkTarget } from '@/app/apps/[slug]/ModuleDeepLinkTarget';
import { EmptyState, ErrorState, LoadingState } from '@/components/ExperiencePrimitives';
import { ShellWorkspaceBadge } from './ShellChrome';
import CoreSuiteWorkdayBrief from './CoreSuiteWorkdayBrief';
import { buildScriptOpsWorkflowFocus } from '@/lib/companion-workflow';
import OutcomeWorkflowAction from './OutcomeWorkflowAction';
import quality from './CreativeWorkspaceQuality.module.css';
import workflow from './ScriptOpsWorkflow.module.css';

type Row = Record<string, any>;
type Section = 'dashboard' | 'library' | 'generate' | 'sync' | 'account' | 'admin';
type Workspace = {
  metrics: Row;
  categories: Row[];
  syncRuns: Row[];
  recentScripts: Row[];
  access: Row;
  planUsage: Row;
  execution: Row;
  catalog: Row;
};
type Library = { scripts: Row[]; page: number; total: number; totalPages: number };
type Detail = {
  script: Row;
  versions: Row[];
  reviews: Row[];
  downloads: Row[];
  syncHistory: Row[];
  favorite: boolean;
  execution: Row;
};

const colors = {
  bg: '#020711',
  panel: '#061025',
  panel2: '#08182e',
  border: 'rgba(56,189,248,.19)',
  text: '#e8f4ff',
  muted: '#8ba3bf',
  blue: '#2997ff',
  blueSoft: '#7dd3fc',
  red: '#ef4444',
  green: '#4ade80',
  amber: '#fbbf24',
  violet: '#a78bfa',
};
const card: React.CSSProperties = {
  border: `1px solid ${colors.border}`,
  borderRadius: 18,
  background: 'linear-gradient(145deg,rgba(8,24,46,.96),rgba(3,10,22,.98))',
  padding: 18,
  boxShadow: '0 18px 54px rgba(0,0,0,.22)',
};
const input: React.CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  border: `1px solid ${colors.border}`,
  borderRadius: 10,
  background: '#030a17',
  color: colors.text,
  padding: '10px 12px',
  outline: 'none',
};
const button: React.CSSProperties = {
  border: 0,
  borderRadius: 10,
  padding: '10px 14px',
  background: 'linear-gradient(135deg,#137ee8,#0754b5)',
  color: '#fff',
  fontWeight: 850,
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 7,
};
const secondary: React.CSSProperties = {
  ...button,
  background: 'rgba(41,151,255,.08)',
  border: `1px solid ${colors.border}`,
  color: '#dbeafe',
};

const sections: Array<{ id: Section; label: string; icon: React.ComponentType<any> }> = [
  { id: 'dashboard', label: 'Operations Dashboard', icon: TerminalSquare },
  { id: 'library', label: 'Script Library', icon: FileCode2 },
  { id: 'generate', label: 'AI Drafting', icon: Bot },
  { id: 'sync', label: 'GitHub Sync', icon: GitBranch },
  { id: 'account', label: 'Account', icon: UserRound },
  { id: 'admin', label: 'Admin', icon: Settings2 },
];
const languages = ['powershell', 'python', 'batch', 'bash'] as const;

function errorMessage(error: unknown, fallback: string) {
  return (error as any)?.error || (error as any)?.message || fallback;
}
function date(value: unknown) {
  if (!value) return '—';
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.valueOf()) ? '—' : parsed.toLocaleString();
}
function libraryName(value: unknown) {
  const source = String(value ?? '').trim();
  const known: Record<string, string> = {
    manual: 'Organization library',
    built_in: 'Built-in library',
    github: 'Approved GitHub library',
    imported: 'Imported library',
  };
  if (known[source.toLowerCase()]) return known[source.toLowerCase()];
  return source ? source.replaceAll('_', ' ') : 'Organization library';
}
function badge(value: string): React.CSSProperties {
  const color =
    value === 'approved' || value === 'completed' || value === 'active'
      ? colors.green
      : value === 'failed' || value === 'critical_findings' || value === 'deprecated'
        ? colors.red
        : value === 'review' || value === 'running' || value === 'queued'
          ? colors.amber
          : colors.blueSoft;
  return {
    color,
    border: `1px solid ${color}66`,
    background: `${color}16`,
    borderRadius: 999,
    padding: '3px 8px',
    fontSize: 10,
    fontWeight: 900,
    letterSpacing: '.06em',
    textTransform: 'uppercase',
  };
}
function sectionFromTarget(sectionId?: string): Section {
  if (sectionId?.includes('generation')) return 'generate';
  if (
    sectionId?.includes('download') ||
    sectionId?.includes('script') ||
    sectionId?.includes('editor') ||
    sectionId?.includes('review')
  )
    return 'library';
  if (sectionId?.includes('sync')) return 'sync';
  if (sectionId?.includes('account') || sectionId?.includes('billing')) return 'account';
  if (sectionId?.includes('admin')) return 'admin';
  return 'dashboard';
}

function sectionFromView(view?: string): Section {
  if (['library', 'review', 'runs', 'versions'].includes(view || '')) return 'library';
  if (view === 'generate') return 'generate';
  if (view === 'sources') return 'sync';
  if (view === 'settings') return 'account';
  if (view === 'admin') return 'admin';
  return 'dashboard';
}

export default function NinjamationShell({
  routePath,
  embedded = false,
  view,
  hrefFor = path => path,
  canWrite,
  canManage,
}: {
  baseUrl?: string;
  routePath?: string;
  embedded?: boolean;
  view?: string;
  hrefFor?: (path: string) => string;
  canWrite: boolean;
  canManage: boolean;
}) {
  const router = useRouter();
  const {user,captureIdentity}=useAuth();
  const deepLink = useModuleDeepLinkTarget();
  const [active, setActive] = useState<Section>(() =>
    view ? sectionFromView(view) : sectionFromTarget(deepLink.sectionId),
  );
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [library, setLibrary] = useState<Library | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const selectedScript=useRef<string|null>(null),[detailLoading,setDetailLoading]=useState(false),[detailFailed,setDetailFailed]=useState<string|null>(null);
  const librarySequence=useRef(0),detailSequence=useRef(0);
  const [libraryLoading,setLibraryLoading]=useState(false);
  const [libraryFailed,setLibraryFailed]=useState(false);
  const [account, setAccount] = useState<Row | null>(null);
  const [admin, setAdmin] = useState<Row | null>(null);
  const [accountLoading,setAccountLoading]=useState(false),[adminLoading,setAdminLoading]=useState(false);
  const [accountError,setAccountError]=useState(''),[adminError,setAdminError]=useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [lifecycleNote,setLifecycleNote]=useState('');
  const lifecycleLock=useRef(false);
  useEffect(()=>setLifecycleNote(''),[detail?.script?.id,detail?.script?.version]);
  const [query, setQuery] = useState({
    search: '',
    format: '',
    category: '',
    source: '',
    status: view==='review'?'review':'',
    sort: view==='runs'?'downloads':view==='versions'?'updated':'name',
    favoritesOnly: false,
    ownedOnly: false,
    includeDeprecated: view==='versions'||view==='runs',
  });
  const lastLibraryRequest=useRef({page:1,filters:{...query}});
  const [generation, setGeneration] = useState({
    prompt: '',
    name: '',
    language: 'powershell',
    category: 'AI generated',
    riskTier: 'medium',
  });
  const [manual, setManual] = useState({
    name: '',
    description: '',
    language: 'powershell',
    category: 'General',
    riskTier: 'medium',
    content: '',
  });
  const routeHref = hrefFor;
  const navigateSection = (next: Section) => {
    if (!embedded) {
      setActive(next);
      return;
    }
    router.push(
      routeHref(
        next === 'dashboard'
          ? '/dashboard'
          : next === 'sync'
            ? '/sources'
            : next === 'account'
              ? '/settings'
              : `/${next}`,
      ),
    );
  };

  const deepScriptId = useMemo(() => {
    const match = /^\/scripts\/([A-Za-z0-9-]+)$/.exec((routePath ?? deepLink.routePath ?? '').split(/[?#]/u,1)[0]);
    return match?.[1] ?? null;
  }, [deepLink.routePath, routePath]);

  const loadWorkspace = useCallback(async () => {
    const value = (await moduleShellApi.ninjamation.productWorkspace()) as Workspace;
    setWorkspace(value);
    return value;
  }, []);
  const loadLibrary = useCallback(async (page = 1, filters = query) => {
    const sequence=++librarySequence.current,tenant=getActiveTenantId();
    setLibrary(null);setLibraryLoading(true);setLibraryFailed(false);
    lastLibraryRequest.current={page,filters:{...filters}};
    try {
      const value = (await moduleShellApi.ninjamation.productScripts({ ...filters, page })) as Library;
      if(sequence===librarySequence.current&&tenant===getActiveTenantId())setLibrary(value);
      return value;
    } catch(caught){
      if(sequence===librarySequence.current&&tenant===getActiveTenantId())setLibraryFailed(true);
      throw caught;
    } finally {
      if(sequence===librarySequence.current)setLibraryLoading(false);
    }
  }, [query]);
  const loadDetail = useCallback(async (id: string) => {
    const sequence=++detailSequence.current,tenant=getActiveTenantId(),identity=captureIdentity(user);
    const current=()=>sequence===detailSequence.current&&tenant===getActiveTenantId()&&identity();
    selectedScript.current=id;
    setDetail(null);setDetailLoading(true);setDetailFailed(null);setActive('library');
    try {
      const value = (await moduleShellApi.ninjamation.productDetail(id)) as Detail;
      if(!current())return value;
      if(value?.script?.id!==id||typeof value.script.displayName!=='string'||!value.script.displayName||!Number.isSafeInteger(value.script.currentVersionNumber)||value.script.currentVersionNumber<1||!Array.isArray(value.versions)||!Array.isArray(value.reviews)||!Array.isArray(value.downloads)||!Array.isArray(value.syncHistory))throw new Error('The requested script could not be verified.');
      setDetail(value);
      return value;
    } catch(caught) {
      if(current())setDetailFailed(id);
      throw caught;
    } finally {
      if(current())setDetailLoading(false);
    }
  }, [user,captureIdentity]);
  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await loadWorkspace();
      if (active === 'library' || deepScriptId) {
        const id=selectedScript.current??deepScriptId;
        const {page,filters}=lastLibraryRequest.current;
        // A failed library search must not hide an authorized exact script or receipt.
        await Promise.allSettled([loadLibrary(page,filters),...(id?[loadDetail(id)]:[])]);
      }
    } catch (caught) {
      setError(errorMessage(caught, 'Could not load Script Ops'));
    } finally {
      setLoading(false);
    }
  }, [active, deepScriptId, loadDetail, loadLibrary, loadWorkspace]);

  useEffect(() => {
    void refresh();
    return ()=>{librarySequence.current++;detailSequence.current++;};
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setActive(view ? sectionFromView(view) : sectionFromTarget(deepLink.sectionId));
  }, [deepLink.sectionId, view]);
  const readAccount=useCallback(async()=>{const tenant=getActiveTenantId();setAccountLoading(true);setAccountError('');
    try{const value=(await moduleShellApi.ninjamation.account()) as Row;if(tenant===getActiveTenantId())setAccount(value);}
    catch(caught){if(tenant===getActiveTenantId())setAccountError(errorMessage(caught,'Could not load account and usage'));}
    finally{if(tenant===getActiveTenantId())setAccountLoading(false);}
  },[]);
  const readAdmin=useCallback(async()=>{if(!canManage)return;const tenant=getActiveTenantId();setAdminLoading(true);setAdminError('');
    try{const value=(await moduleShellApi.ninjamation.admin()) as Row;if(tenant===getActiveTenantId())setAdmin(value);}
    catch(caught){if(tenant===getActiveTenantId())setAdminError(errorMessage(caught,'Could not load administration'));}
    finally{if(tenant===getActiveTenantId())setAdminLoading(false);}
  },[canManage]);
  useEffect(()=>{if(active==='account'&&!account)void readAccount();if(active==='admin'&&canManage&&!admin)void readAdmin();},[active,account,admin,canManage,readAccount,readAdmin]);
  useEffect(()=>{if(!detail?.script?.id)return;const target=window.location.hash;
    if(!['#scriptops-download-history','#scriptops-version-history','#ninjamation-review'].includes(target))return;
    const frame=window.requestAnimationFrame(()=>{const node=document.getElementById(target.slice(1));if(node){if(node instanceof HTMLDetailsElement)node.open=true;node.focus({preventScroll:true});node.scrollIntoView({block:'start'});}});
    return()=>window.cancelAnimationFrame(frame);
  },[detail?.script?.id]);


  async function browseLibrary(page: number, filters = query) {
    setBusy('search');
    setError(null);setNotice(null);
    detailSequence.current++;selectedScript.current=null;setDetail(null);setDetailFailed(null);setDetailLoading(false);
    try {
      await loadLibrary(page, filters);
    } catch (caught) {
      setError(errorMessage(caught, 'Could not search the script library'));
    } finally {
      setBusy(null);
    }
  }

  async function search(event: React.FormEvent) {
    event.preventDefault();
    await browseLibrary(1);
  }

  function chooseLibrarySource(source: string) {
    const filters = { ...query, source };
    setQuery(filters);
    void browseLibrary(1, filters);
  }

  function chooseReadyLibrary(){
    const filters={...query,status:query.status==='approved'?'':'approved',includeDeprecated:false};
    setQuery(filters);void browseLibrary(1,filters);
  }

  function chooseReadyAutomationPacks(){
    // One deliberate starting point for the current organization's reviewed
    // catalog. Clear stale searches/favorites/ownership/other filters, but do
    // not grant access, review a draft, or change a script's approval.
    const filters={search:'',format:'',category:'',source:'automationpacks',status:'approved',
      sort:'name',favoritesOnly:false,ownedOnly:false,includeDeprecated:false};
    setQuery(filters);void browseLibrary(1,filters);
  }

  async function toggleFavorite() {
    if (!canWrite || !detail || busy) return;
    setBusy('favorite');
    try {
      if (detail.favorite) await moduleShellApi.ninjamation.unfavorite(detail.script.id);
      else await moduleShellApi.ninjamation.favorite(detail.script.id);
      await Promise.all([loadDetail(detail.script.id), loadWorkspace(), loadLibrary()]);
      setNotice(detail.favorite ? 'Removed from saved scripts.' : 'Saved to your favorites.');
    } catch (caught) {
      setError(errorMessage(caught, 'Could not update the favorite'));
    } finally {
      setBusy(null);
    }
  }
  async function copySource() {
    if (!detail?.script.content) return;
    try {
      await navigator.clipboard.writeText(String(detail.script.content));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setError('Clipboard permission was not available.');
    }
  }
  async function downloadSource(asHandoff=false) {
    if (!detail || busy) return;
    const reviewed=reviewedScriptIdentity(detail.script),tenant=getActiveTenantId(),selection=detailSequence.current;
    if(!reviewed||!tenant||!user){setError('Reopen the active approved version before downloading.');return;}
    const identity=captureIdentity(user),sourceFilename=detail.script.fileName || (asHandoff?`script-v${reviewed.expectedVersion}.txt`:`${detail.script.displayName || 'ninjamation-script'}.txt`);
    if(asHandoff&&!safeScriptHandoffFilename(sourceFilename)){setError('The reviewed filename is not safe for an offline package. Download the verified source normally.');return;}
    setBusy(asHandoff?'handoff-package':'download');
    setError(null);
    try {
      const blob=await moduleShellApi.ninjamation.productDownload(reviewed.id,{expectedVersion:reviewed.expectedVersion,expectedSha256:reviewed.expectedSha256});
      const packageFile=asHandoff?await buildReviewedScriptHandoff(blob,reviewed,sourceFilename):null;
      if(!asHandoff&&!await verifyReviewedScriptBlob(blob,reviewed.expectedSha256))throw new Error('The received file does not match the reviewed SHA-256. No file was saved.');
      if(!identity()||tenant!==getActiveTenantId()||selection!==detailSequence.current)throw new Error('The selected script or organization changed. No file was saved.');
      const url = URL.createObjectURL(packageFile?.blob??blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = packageFile?.filename??sourceFilename;
      link.hidden = true;
      document.body.append(link);
      link.click();
      globalThis.setTimeout(() => {
        URL.revokeObjectURL(url);
        link.remove();
      }, 1_000);
      setNotice(
        asHandoff?`Downloaded offline handoff package for approved version ${reviewed.expectedVersion}. Exact source bytes, checksum and manifest included. Nothing was executed.`:`Downloaded approved version ${reviewed.expectedVersion}. Received bytes matched the reviewed SHA-256.`,
      );
      await Promise.all([loadDetail(detail.script.id), loadWorkspace()]);
    } catch (caught) {
      setError(errorMessage(caught, 'Could not download the approved script'));
    } finally {
      setBusy(null);
    }
  }
  async function lifecycle(action: 'review' | 'approve' | 'reject' | 'retire',guidedNote?:string) {
    const permitted = action === 'review' ? canWrite : canManage;
    if (!permitted || !detail || busy || lifecycleLock.current || !user) return;
    const source=detail.script,tenant=getActiveTenantId(),identity=captureIdentity(user),selection=detailSequence.current;
    const id=String(source.id),version=Number(source.version),edition=source.scriptVersionId,sha=source.contentSha256,note=(guidedNote??lifecycleNote).trim();
    if(!tenant||!id||!Number.isSafeInteger(version)||version<1||typeof edition!=='string'||!edition||typeof sha!=='string'||!(/^[a-f0-9]{64}$/.test(sha))) {setError('Reload the exact source edition before changing its review state.');return;}
    const same=(r:Row|undefined,status:string)=>!!r&&r.id===id&&r.version===version+1&&r.scriptVersionId===edition&&r.contentSha256===sha&&r.status===status;
    const status={review:'review',approve:'approved',reject:'draft',retire:'retired'}[action];
    const decision={review:'submitted',approve:'approved',reject:'rejected',retire:'retired'}[action];
    const owns=()=>identity()&&tenant===getActiveTenantId()&&selection===detailSequence.current;
    const priorIds=new Set(detail.reviews.map(r=>r.id));
    lifecycleLock.current=true;setBusy(action);setError(null);setNotice(null);
    try {
      let result;
      if(action==='review')result=await moduleShellApi.ninjamation.submitReview(id,version,note||undefined);
      else if(action==='approve')result=await moduleShellApi.ninjamation.approve(id,version,note||undefined);
      else if(action==='reject')result=await moduleShellApi.ninjamation.reject(id,version,note||undefined);
      else result=await moduleShellApi.ninjamation.retire(id,version,note||undefined);
      if(!owns())return;
      if(!same((result as {script?:Row})?.script,status))throw Error('The exact source transition could not be confirmed. Reload before another decision.');
      const current=await moduleShellApi.ninjamation.productDetail(id) as Detail;
      if(!owns())return;
      if(!same(current?.script,status)||!Array.isArray(current.reviews)||!current.reviews.some(r=>r.id&&!priorIds.has(r.id)&&r.scriptVersionId===edition&&r.decision===decision&&String(r.note??'')===note))throw Error('The exact recorded review note and source transition could not be confirmed. Reload before another decision.');
      setDetail(current);setLifecycleNote('');
      setNotice(action==='review'?'Submitted exact version for organization-admin review.':action==='approve'?'Approved current immutable version.':action==='reject'?'Returned exact version to draft.':'Exact script retired.');
      await Promise.all([loadWorkspace(),loadLibrary()]);
    } catch (caught) {
      if(owns()){
        setError(errorMessage(caught, `Could not ${action} the script`)+' Current state will be reloaded; no second action was sent.');
        try{await loadDetail(id);}catch{/* The source remains withheld until a successful reload. */}
      }
    } finally { lifecycleLock.current=false;setBusy(null); }
  }

  async function openNewDraft(id: string) {
    if (embedded) {
      router.push(routeHref('/scripts/' + encodeURIComponent(id)));
      return;
    }
    await Promise.all([loadWorkspace(), loadLibrary()]);
    await loadDetail(id);
  }

  async function generateScript(event: React.FormEvent) {
    event.preventDefault();
    if (!canWrite || busy) return;
    setBusy('generate');
    setError(null);
    setNotice(null);
    try {
      const result = (await moduleShellApi.ninjamation.productGenerate({
        ...generation,
        language: generation.language as any,
        riskTier: generation.riskTier as any,
        idempotencyKey: globalThis.crypto?.randomUUID?.() ?? `generate-${Date.now()}`,
      })) as Row;
      setNotice(
        'Validated AI draft created. Static analysis and human approval are still required.',
      );
      setGeneration({ ...generation, prompt: '', name: '' });
      await openNewDraft(result.script.id);
    } catch (caught) {
      setError(errorMessage(caught, 'Could not generate the script'));
    } finally {
      setBusy(null);
    }
  }
  async function createManual(event: React.FormEvent) {
    event.preventDefault();
    if (!canManage || busy) return;
    setBusy('manual');
    setError(null);
    try {
      const result = (await moduleShellApi.ninjamation.create({
        ...manual,
        language: manual.language as any,
        riskTier: manual.riskTier as any,
      })) as Row;
      setNotice('Manual script draft created.');
      setManual({ ...manual, name: '', description: '', content: '' });
      await openNewDraft(result.script?.id ?? result.id);
    } catch (caught) {
      setError(errorMessage(caught, 'Could not create the draft'));
    } finally {
      setBusy(null);
    }
  }
  async function queueSync() {
    if (!canManage || busy) return;
    setBusy('sync');
    setError(null);
    try {
      const result = (await moduleShellApi.ninjamation.queueSync({
        idempotencyKey: globalThis.crypto?.randomUUID?.() ?? `sync-${Date.now()}`,
      })) as Row;
      setNotice(
        result.replayed
          ? 'Existing sync request returned.'
          : 'Allowlisted AutomationPacks sync queued through the shared job worker.',
      );
      await loadWorkspace();
    } catch (caught) {
      setError(errorMessage(caught, 'Could not queue GitHub sync'));
    } finally {
      setBusy(null);
    }
  }
  async function retrySync(id: string) {
    if (!canManage || busy) return;
    setBusy(`retry:${id}`);
    setError(null);
    try {
      await moduleShellApi.ninjamation.retrySync(
        id,
        globalThis.crypto?.randomUUID?.() ?? `retry-${Date.now()}`,
      );
      setNotice('Failed sync queued for bounded retry.');
      await loadWorkspace();
    } catch (caught) {
      setError(errorMessage(caught, 'Could not retry GitHub sync'));
    } finally {
      setBusy(null);
    }
  }
  async function setSchedule(enabled: boolean) {
    if (!canManage || busy) return;
    setBusy('schedule');
    setError(null);
    try {
      await moduleShellApi.ninjamation.updateSyncSchedule({ intervalSeconds: 86_400, enabled });
      setNotice(
        enabled
          ? 'Daily shared-job synchronization enabled.'
          : 'Automatic synchronization disabled.',
      );
      setAdmin(await moduleShellApi.ninjamation.admin());
    } catch (caught) {
      setError(errorMessage(caught, 'Could not update the sync schedule'));
    } finally {
      setBusy(null);
    }
  }

  const metrics = workspace?.metrics ?? {};
  const selectedFindings = detail?.script.staticAnalysis?.findings ?? [];
  const applicationStack = workspace?.access.source === 'application_stack';
  const accessLabel = applicationStack ? 'Application Stack' : workspace?.access.plan;

  return (
    <div
      data-testid="shell-ninjamation"
      className={quality.workspace}
      aria-busy={Boolean(busy)}
      style={{
        minHeight: embedded ? 0 : '100vh',
        background:
          embedded ? 'transparent' : 'radial-gradient(circle at 12% 0%,rgba(41,151,255,.16),transparent 34%),radial-gradient(circle at 88% 10%,rgba(185,28,28,.1),transparent 28%),#020711',
        color: colors.text,
        colorScheme: 'dark',
        padding: embedded ? 0 : 'clamp(16px,3vw,34px)',
        boxSizing: 'border-box',
      }}
    >
      {!embedded && (
        <header
          style={{
            maxWidth: 1480,
            margin: '0 auto 18px',
            display: 'flex',
            gap: 16,
            alignItems: 'center',
            flexWrap: 'wrap',
          }}
        >
          <div
            style={{
              width: 48,
              height: 48,
              display: 'grid',
              placeItems: 'center',
              borderRadius: 14,
              background: 'linear-gradient(145deg,#1688ff,#06142d)',
              border: '1px solid #38bdf866',
              boxShadow: '0 0 34px #1688ff2f',
            }}
          >
            <TerminalSquare />
          </div>
          <div>
            <div style={{ display: 'flex', gap: 9, alignItems: 'center' }}>
              <h1 style={{ margin: 0, fontSize: 'clamp(25px,4vw,40px)', letterSpacing: '-.045em' }}>
                SCRIPT OPS
              </h1>
              <ShellWorkspaceBadge />
            </div>
            <p style={{ margin: '4px 0 0', color: colors.muted }}>
              Find, create, review, approve, and safely hand off reusable automation scripts.
            </p>
          </div>
          <div
            data-testid="notice-ninjamation-no-execution"
            style={{
              marginLeft: 'auto',
              maxWidth: 460,
              padding: '9px 12px',
              borderRadius: 10,
              background: '#312e8129',
              border: '1px solid #8b5cf666',
              color: '#ddd6fe',
              fontSize: 12,
              lineHeight: 1.45,
            }}
          >
            <LockKeyhole size={14} style={{ verticalAlign: 'middle', marginRight: 6 }} />
            Script Ops never executes script source in the browser, web server, or API process.
          </div>
        </header>
      )}

      {!embedded && (
        <nav
          aria-label="Script Ops workspace"
          style={{
            maxWidth: 1480,
            margin: '0 auto 18px',
            display: 'flex',
            gap: 8,
            overflowX: 'auto',
            paddingBottom: 4,
          }}
        >
          {sections.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              data-testid={`nav-ninjamation-${id}`}
              onClick={() => navigateSection(id)}
              disabled={Boolean(busy)}
              style={{
                ...secondary,
                whiteSpace: 'nowrap',
                background:
                  active === id
                    ? 'linear-gradient(135deg,#137ee8,#6d28d9)'
                    : 'rgba(41,151,255,.06)',
                borderColor: active === id ? '#2997ff88' : colors.border,
              }}
            >
              <Icon size={15} />
              {label}
            </button>
          ))}
        </nav>
      )}

      <div style={{ maxWidth: 1480, margin: '0 auto' }}>
        {error && (
          <div data-testid="text-ninjamation-error" style={{ marginBottom: 14 }}>
            <ErrorState
              title="Script Ops request failed"
              description={error}
              action={
                <button style={secondary} onClick={() => {if(detailFailed){setError(null);void loadDetail(detailFailed).catch(()=>undefined);}else if(libraryFailed){const {page,filters}=lastLibraryRequest.current;setError(null);void loadLibrary(page,filters).catch(()=>undefined);}else void refresh();}}>
                  Try again
                </button>
              }
            />
          </div>
        )}
        {notice && (
          <div
            data-testid="text-ninjamation-notice"
            role="status"
            style={{
              marginBottom: 14,
              padding: '11px 14px',
              borderRadius: 11,
              background: '#14532d3b',
              border: '1px solid #4ade8055',
              color: '#bbf7d0',
            }}
          >
            {notice}
          </div>
        )}
        {!canWrite && (
          <div
            data-testid="ninjamation-read-only"
            role="status"
            style={{ ...card, marginBottom: 14, borderColor: '#fbbf2455', color: '#fde68a' }}
          >
            <ShieldCheck size={16} style={{ verticalAlign: -3, marginRight: 8 }} />
            Read-only library access lets you inspect, copy, and download approved scripts. Creating drafts,
            saving favorites, changing review status, and refreshing shared sources require contributor or
            administrator access.
          </div>
        )}
        {loading ? (
          <LoadingState label="Loading the automation arsenal" />
        ) : workspace ? (
          <>
            {active === 'dashboard' && (
              <section
                id="ninjamation-dashboard"
                data-testid="section-ninjamation-dashboard"
                style={{ display: 'grid', gap: 16 }}
              >
                <header className={workflow.hero}>
                  <div className={workflow.heroCopy}><span className={workflow.kicker}>SCRIPT OPS / AUTOMATION LIBRARY</span><h2>Find the right automation. Deliver the reviewed edition.</h2><p>Discover ready-to-use AutomationPacks, check the actual revision, and hand off a verified script or TechDeck draft. Script Ops never executes it.</p><button type="button" style={button} disabled={Boolean(busy)} onClick={()=>navigateSection('library')}><FileCode2 size={17} aria-hidden="true"/>Open script library</button></div>
                  <span aria-hidden="true" className={workflow.heroArt} style={{'--scriptops-art':'url(/app-brand/scriptops-workbench.svg)'} as React.CSSProperties}/>
                </header>
                <div className={workflow.kpiGrid} aria-label="Current script workload">
                  {[
                    ['Approved scripts',metrics.approved,ShieldCheck],
                    ['Awaiting review',metrics.inReview,FileClock],
                    ['Favorites',metrics.favorites,Heart],
                    ['Downloads',metrics.downloads,Download],
                  ].map(([label,value,Icon]:any)=><article key={label} className={workflow.kpi}><Icon size={17} aria-hidden="true"/><strong>{typeof value==='number'?value:'—'}</strong><span>{label}</span></article>)}
                </div>
                {workspace && (
                  <CoreSuiteWorkdayBrief
                    moduleId="ninjamation"
                    eyebrow="Next best script actions"
                    brief={buildScriptOpsWorkflowFocus(workspace)}
                    hrefFor={routeHref}
                  />
                )}
                <CoreSuiteSection title="Script library totals" description="Expand the detailed counts when reviewing your workspace.">
<div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))',
                    gap: 12,
                  }}
                >
                  {[
                    ['Scripts', metrics.scripts ?? 0, FileCode2],
                    ['Approved', metrics.approved ?? 0, ShieldCheck],
                    ['In review', metrics.inReview ?? 0, FileClock],
                    ['Favorites', metrics.favorites ?? 0, Heart],
                    ['Downloads', metrics.downloads ?? 0, Download],
                    ['AI drafts', metrics.generated ?? 0, Bot],
                  ].map(([label, value, Icon]: any) => (
                    <article key={label} style={card}>
                      <Icon size={18} color={colors.blueSoft} />
                      <strong style={{ display: 'block', fontSize: 30, marginTop: 9 }}>
                        {value}
                      </strong>
                      <span style={{ color: colors.muted }}>{label}</span>
                    </article>
                  ))}
                </div>
</CoreSuiteSection>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,330px),1fr))',
                    gap: 14,
                  }}
                >
                  <article style={card}>
                    <span
                      style={{
                        color: colors.blueSoft,
                        fontWeight: 900,
                        letterSpacing: '.12em',
                        fontSize: 11,
                      }}
                    >
                      SCRIPT LIBRARY
                    </span>
                    <h2>Find scripts in AutomationPacks</h2>
                    <p style={{ color: colors.muted, fontSize: 13 }}>
                      Browse the catalog first. Approved versions can be downloaded directly from the library.
                    </p>
                    <details style={{ color: colors.muted, fontSize: 12, marginBottom: 12 }}>
                      <summary style={{ cursor: 'pointer' }}>Technical library source</summary>
                      <p>{workspace?.catalog.repository} · {workspace?.catalog.branch}</p>
                      <code style={{ color: '#bfdbfe', overflowWrap: 'anywhere' }}>{workspace?.catalog.pinnedCommit}</code>
                    </details>
                    <button style={button} onClick={() => navigateSection('library')}>
                      <FileCode2 size={15} />
                      Browse the library
                    </button>
                  </article>
                  <article style={card}>
                    <span
                      style={{
                        color: colors.blueSoft,
                        fontWeight: 900,
                        letterSpacing: '.12em',
                        fontSize: 11,
                      }}
                    >
                      ACCESS + USAGE
                    </span>
                    <h2 style={{ textTransform: 'capitalize' }}>{accessLabel}</h2>
                    <p style={{ color: colors.muted }}>
                      Downloads this month: {workspace?.planUsage.downloadCount ?? 0}
                      {workspace?.access.limits?.monthlyDownloads === null
                        ? ' · unlimited'
                        : ` / ${workspace?.access.limits?.monthlyDownloads ?? 0}`}
                    </p>
                    <p style={{ color: colors.muted }}>
                      AI generations: {workspace?.planUsage.generationCount ?? 0}
                      {workspace?.access.limits?.monthlyGenerations === null
                        ? ' · unlimited'
                        : ` / ${workspace?.access.limits?.monthlyGenerations ?? 0}`}
                    </p>
                    <a href="/app/billing" style={{ ...button, textDecoration: 'none' }}>
                      Manage in OperatorOS
                    </a>
                  </article>
                  <article style={{ ...card, borderColor: '#8b5cf666' }}>
                    <span
                      style={{
                        color: '#fca5a5',
                        fontWeight: 900,
                        letterSpacing: '.12em',
                        fontSize: 11,
                      }}
                    >
                      SAFE DELIVERY
                    </span>
                    <h2>Reviewed scripts, ready for your approved tools</h2>
                    <p style={{ color: colors.muted }}>
                      Script Ops prepares, checks, approves, and downloads scripts. Run them only
                      through your organization&apos;s approved management tool after a technician reviews them.
                    </p>
                    <span style={badge('deprecated')}>Does not run scripts</span>
                  </article>
                </div>
              </section>
            )}

            {active === 'library' && (
              <section id="ninjamation-scripts" style={{ display: 'grid', gap: 14 }}>
                <span id="ninjamation-library" tabIndex={-1} />
                <span id="ninjamation-downloads" tabIndex={-1} />
                <section className={workflow.libraryHeader} aria-label="Choose a script library">
                  <div className={workflow.libraryTitle}>
                    <span className={workflow.titleMark}><FileCode2 size={23} aria-hidden="true"/></span>
                    <div><span className={workflow.kicker}>READY LIBRARY / ORGANIZATION WORKSPACE</span><h2>Find a script before writing one</h2><p>Start with approved AutomationPacks already available to your organization. New or changed editions still require independent review.</p></div>
                  </div>
                  <div className={workflow.primaryActions}>
                    <button type="button" disabled={busy==='search'} style={{...button,minHeight:44}} onClick={chooseReadyAutomationPacks}>
                      <ShieldCheck size={16} aria-hidden="true"/>Browse ready AutomationPacks
                    </button>
                    {canManage&&canWrite&&<a href="#scriptops-independent-review" className={workflow.secondaryLink}><Clipboard size={15} aria-hidden="true"/>Independent draft review desk</a>}
                  </div>
                  <div role="group" aria-label="Library source" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {[['', 'All scripts'], ['automationpacks', 'AutomationPacks']].map(([source, label]) => (
                      <button key={label} type="button" aria-pressed={query.source === source} disabled={busy === 'search'}
                        style={query.source === source ? button : secondary} onClick={() => chooseLibrarySource(source)}>
                        {source ? <GitBranch size={15} /> : <FileCode2 size={15} />}
                        {label}
                      </button>
                    ))}
                    <button type="button" aria-pressed={query.status==='approved'} disabled={busy==='search'} style={query.status==='approved'?button:secondary} onClick={chooseReadyLibrary}>
                      <ShieldCheck size={15}/>Ready to download only
                    </button>
                  </div>
                </section>
                {Number(workspace?.catalog?.reviewedCount??0)>0&&<ScriptOpsReviewedCatalog canAdopt={canManage&&canWrite} onAdopted={chooseReadyAutomationPacks} onOpen={id=>void openNewDraft(id).catch(caught=>setError(errorMessage(caught,'Could not open the reviewed script')))}/>}
                <form
                  onSubmit={search}
                  style={{
                    ...card,
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,170px),1fr))',
                    gap: 9,
                    alignItems: 'end',
                  }}
                >
                  <label>
                    <span style={{ color: colors.muted, fontSize: 12 }}>Search scripts</span>
                    <div style={{ position: 'relative' }}>
                      <Search
                        size={15}
                        style={{ position: 'absolute', left: 11, top: 12, color: colors.muted }}
                      />
                      <input
                        aria-label="Search scripts"
                        data-testid="input-ninjamation-search"
                        value={query.search}
                        onChange={(e) => setQuery({ ...query, search: e.target.value })}
                        style={{ ...input, paddingLeft: 34 }}
                        placeholder="Name, purpose, or category"
                      />
                    </div>
                  </label>
                  <label>
                    <span style={{ color: colors.muted, fontSize: 12 }}>Format</span>
                    <select
                      aria-label="Script format"
                      value={query.format}
                      onChange={(e) => setQuery({ ...query, format: e.target.value })}
                      style={input}
                    >
                      <option value="">All formats</option>
                      {[
                        'powershell',
                        'python',
                        'batch',
                        'bash',
                        'vbscript',
                        'javascript',
                        'typescript',
                        'autohotkey',
                        'registry',
                        'xml',
                        'json',
                        'yaml',
                      ].map((value) => (
                        <option key={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span style={{ color: colors.muted, fontSize: 12 }}>Category</span>
                    <select
                      aria-label="Script category"
                      value={query.category}
                      onChange={(e) => setQuery({ ...query, category: e.target.value })}
                      style={input}
                    >
                      <option value="">All categories</option>
                      {workspace?.categories.map((row) => (
                        <option key={row.category}>{row.category}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span style={{ color: colors.muted, fontSize: 12 }}>Sort</span>
                    <select
                      aria-label="Sort scripts"
                      value={query.sort}
                      onChange={(e) => setQuery({ ...query, sort: e.target.value })}
                      style={input}
                    >
                      <option value="name">Name</option>
                      <option value="updated">Recently updated</option>
                      <option value="newest">Newest</option>
                      <option value="downloads">Most downloaded</option>
                    </select>
                  </label>
                  <button
                    data-testid="button-ninjamation-search"
                    style={button}
                    disabled={busy === 'search'}
                  >
                    <Filter size={15} />
                    {busy === 'search' ? 'Filtering…' : 'Apply'}
                  </button>
                  <div style={{ gridColumn: '1 / -1', display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                    {query.status==='review'&&<div role="status" style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}><strong style={{color:colors.amber}}>Awaiting review only</strong><button type="button" style={secondary} disabled={busy==='search'} onClick={()=>{const filters={...query,status:''};setQuery(filters);void browseLibrary(1,filters);}}>Show all statuses</button></div>}
                    {[
                      ['favoritesOnly', 'Favorites'],
                      ['ownedOnly', 'My generated'],
                      ['includeDeprecated', 'Include deprecated'],
                    ].map(([key, label]) => (
                      <label
                        key={key}
                        style={{
                          color: colors.muted,
                          fontSize: 13,
                          display: 'inline-flex',
                          gap: 6,
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={(query as any)[key]}
                          disabled={key==='includeDeprecated'&&query.status==='approved'}
                          onChange={(e) => setQuery({ ...query, [key]: e.target.checked })}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                </form>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,360px),1fr))',
                    gap: 14,
                    alignItems: 'start',
                  }}
                >
                  <aside style={{ ...card, maxHeight: 780, overflowY: 'auto' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <h2 style={{ marginTop: 0 }}>{query.source ? 'AutomationPacks' : 'Script library'}</h2>
                      <span style={{ color: colors.muted }}>{library?.total ?? 0}</span>
                    </div>
                    {libraryLoading?<LoadingState label="Loading scripts"/>:libraryFailed?<div role="status"><p>Library results unavailable. Your opened script is independent of these results.</p><button type="button" style={secondary} onClick={()=>{const {page,filters}=lastLibraryRequest.current;void loadLibrary(page,filters).catch(()=>undefined);}}>Retry the exact search</button></div>:(library?.scripts.length ?? 0) === 0 ? (
                      <EmptyState
                        title="No matching scripts"
                        description="Change the filters or have an organization administrator synchronize the allowlisted catalog."
                      />
                    ) : (
                      <div
                        data-testid="list-ninjamation-scripts"
                        style={{ display: 'grid', gap: 8 }}
                      >
                        {library?.scripts.map((script) => (
                          <button
                            key={script.id}
                            data-testid={`button-ninjamation-script-${script.id}`}
                            onClick={() =>
                              embedded
                                ? router.push(routeHref(`/scripts/${script.id}`)+(view==='runs'?'#scriptops-download-history':view==='versions'?'#scriptops-version-history':view==='review'?'#ninjamation-review':''))
                                : void loadDetail(script.id).catch(caught=>setError(errorMessage(caught,'Could not open the script')))
                            }
                            style={{
                              textAlign: 'left',
                              border: `1px solid ${detail?.script.id === script.id ? '#2997ff99' : colors.border}`,
                              borderRadius: 12,
                              background: detail?.script.id === script.id ? '#0b2b52' : '#030b19',
                              color: colors.text,
                              padding: 12,
                              cursor: 'pointer',
                            }}
                          >
                            <div
                              style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}
                            >
                              <strong>{script.displayName}</strong>
                              {script.favorite && (
                                <Heart size={14} fill="#ef4444" color="#ef4444" />
                              )}
                            </div>
                            <div
                              style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 8 }}
                            >
                              <span style={badge(script.status)}>{script.status === 'approved' ? 'Ready to download' : script.status === 'review' ? 'In review' : script.status === 'draft' ? 'Needs review' : 'Retired'}</span>
                              {script.source === 'catalog_import' && script.sourceRepository === workspace?.catalog.repository && (
                                <span style={badge('AutomationPacks')}>AutomationPacks</span>
                              )}
                              <span style={badge(script.language)}>{script.language}</span>
                              {script.syncState === 'deprecated' && (
                                <span style={badge('deprecated')}>deprecated</span>
                              )}
                            </div>
                            <small style={{ color: colors.muted, display: 'block', marginTop: 7 }}>
                              {script.category} · {script.downloadCount} downloads
                            </small>
                          </button>
                        ))}
                      </div>
                    )}
                    {library && library.totalPages > 1 && (
                      <nav aria-label="Script library pages" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 12 }}>
                        <button type="button" style={secondary} disabled={library.page <= 1 || busy === 'search'} onClick={() => void browseLibrary(library.page - 1)}>Previous</button>
                        <span style={{ color: colors.muted }} aria-live="polite">Page {library.page} of {library.totalPages}</span>
                        <button type="button" style={secondary} disabled={library.page >= library.totalPages || busy === 'search'} onClick={() => void browseLibrary(library.page + 1)}>Next</button>
                      </nav>
                    )}
                  </aside>
                  <article id="ninjamation-editor" style={{ ...card, minWidth: 0 }}>
                    {detailLoading ? <LoadingState label="Opening exact script"/> : detailFailed ? <ErrorState title="Requested script unavailable" description="The original source could not be confirmed. No other script was substituted." action={<button type="button" style={secondary} onClick={()=>{setError(null);void loadDetail(detailFailed).catch(()=>undefined);}}>Retry this script</button>}/> : !detail ? (
                      <EmptyState
                        title="Select a script"
                        description="Open a script to review what it does, its safety checks, approval status, prior versions, and download history."
                      />
                    ) : (
                      <>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: 12,
                            flexWrap: 'wrap',
                          }}
                        >
                          <div style={{ flex: 1 }}>
                            <span
                              style={{
                                color: colors.blueSoft,
                                fontSize: 11,
                                fontWeight: 900,
                                letterSpacing: '.12em',
                              }}
                            >
                              {detail.script.category} / {detail.script.language}
                            </span>
                            <h2 style={{ fontSize: 26, margin: '6px 0' }}>
                              {detail.script.displayName}
                            </h2>
                            <p style={{ color: colors.muted }}>{detail.script.description}</p>
                          </div>
                          <button
                            aria-label={detail.favorite ? 'Remove favorite' : 'Add favorite'}
                            style={{ ...secondary, opacity: canWrite ? 1 : .5 }}
                            onClick={() => void toggleFavorite()}
                            disabled={!canWrite || Boolean(busy)}
                          >
                            <Heart
                              size={16}
                              fill={detail.favorite ? '#ef4444' : 'none'}
                              color={detail.favorite ? '#ef4444' : 'currentColor'}
                            />
                            {detail.favorite ? 'Saved' : 'Save'}
                          </button>
                        </div>
                        <div
                          style={{
                            display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))',
                            gap: 8,
                            margin: '14px 0',
                          }}
                        >
                          {[
                            ['Status', detail.script.status],
                            ['Revision', detail.script.currentVersionNumber],
                            ['File check', 'Checked on download'],
                            ['Safety', detail.script.safetyStatus],
                            ['Downloads', detail.script.downloadCount],
                            ['Library', libraryName(detail.script.source)],
                          ].map(([label, value]) => (
                            <div
                              key={String(label)}
                              style={{ background: '#020813', borderRadius: 9, padding: 10 }}
                            >
                              <small style={{ color: colors.muted }}>{label}</small>
                              <strong
                                style={{ display: 'block', marginTop: 4, overflowWrap: 'anywhere' }}
                              >
                                {value}
                              </strong>
                            </div>
                          ))}
                        </div>
                        {reviewedScriptIdentity(detail.script)&&<section aria-label="Approved source delivery" className={workflow.approvedDelivery}>
                          <div><span className={workflow.approvedBadge}><ShieldCheck size={15} aria-hidden="true"/>Reviewed edition</span><h3>Ready to hand off</h3><p>Download the exact checked source or offline package. TechDeck can create a separate draft runbook with its own review.</p></div>
                          <div className={workflow.primaryActions}>
                          {reviewedScriptIdentity(detail.script) && (
                            <button
                              data-testid="button-ninjamation-download"
                              style={{
                                ...button,
                                background: 'linear-gradient(135deg,#15803d,#166534)',
                              }}
                              onClick={() => void downloadSource()}
                              disabled={Boolean(busy)}
                            >
                              <Download size={14} />
                              {busy === 'download' ? 'Preparing…' : 'Download verified version'}
                            </button>
                          )}
                          {reviewedScriptIdentity(detail.script)&&<button type="button" style={secondary} disabled={Boolean(busy)} onClick={()=>void downloadSource(true)} data-testid="button-scriptops-handoff-package"><FileCode2 size={14}/>{busy==='handoff-package'?'Verifying source...':'Download offline technician package (ZIP)'}</button>}
                          </div>
                        </section>}
                        {reviewedScriptIdentity(detail.script)&&<div className={workflow.handoffNav}><a href="#scriptops-approved-handoff">TechDeck runbook, receipt &amp; local file verification</a></div>}
                        <div style={{ position: 'relative' }}>
                          <div
                            style={{
                              position: 'absolute',
                              right: 9,
                              top: 9,
                              display: 'flex',
                              gap: 7,
                            }}
                          >
                            <button
                              data-testid="button-ninjamation-copy"
                              aria-label="Copy script source"
                              style={secondary}
                              onClick={() => void copySource()}
                            >
                              {copied ? <Check size={14} /> : <Clipboard size={14} />}{' '}
                              {copied ? 'Copied' : 'Copy'}
                            </button>
                          </div>
                          <pre
                            data-testid="code-ninjamation-source"
                            style={{
                              background: '#01050c',
                              border: '1px solid #183657',
                              borderRadius: 12,
                              padding: '56px 16px 16px',
                              overflow: 'auto',
                              maxHeight: 500,
                              fontSize: 13,
                              lineHeight: 1.55,
                            }}
                          >
                            <code>{detail.script.content}</code>
                          </pre>
                        </div>
                        <div id="scriptops-approved-handoff" tabIndex={-1}>
                        {reviewedScriptIdentity(detail.script) && (
                          <div style={{ marginTop: 16 }}>
                            <ScriptOpsLocalFileCheck key={'file-check:'+detail.script.id+":"+detail.script.currentVersionNumber} edition={reviewedScriptIdentity(detail.script)!}/>
                            <ScriptOpsRunbookReceipt key={detail.script.id+":"+detail.script.currentVersionNumber} edition={reviewedScriptIdentity(detail.script)!}/>
                            <OutcomeWorkflowAction
                              workflowKey="ninjamation.script_to_techdeck"
                              aggregateId={detail.script.id}
                              sourceVersion={detail.script.currentVersionNumber ?? detail.script.version}
                              sourceDeepLink={`/modules/ninjamation/scripts/${detail.script.id}`}
                              title="Turn this approved script into a TechDeck runbook package"
                              description={`Give technicians a controlled, documented way to use “${detail.script.displayName ?? detail.script.name ?? 'this approved script'}” without executing it from Script Ops.`}
                              destinationLabel="TechDeck"
                              actionLabel="Review TechDeck package"
                              previewItems={[
                                { label: 'One draft TechDeck runbook', detail: 'Purpose, platform, safety notes, and the approved script in a technician-reviewable procedure.' },
                                { label: 'One saved revision', detail: 'Keeps the exact approved script in the runbook history for later comparison.' },
                                { label: 'One checksum evidence record', detail: 'Records the approved version and SHA-256 checksum with the runbook.' },
                              ]}
                              confirmationText="Create a draft runbook, its first revision, and a checksum evidence record. This does not execute the script, change an endpoint, or approve the runbook."
                              disabled={!canWrite}
                              disabledReason={!canWrite ? 'You need script edit access to create a TechDeck package.' : undefined}
                              testId="scriptops-techdeck-handoff"
                            />
                          </div>
                        )}
                        </div>
                        <ScriptOpsAdaptationLineage script={detail.script}/>
                        {canWrite&&<ScriptOpsDraftEditor key={'draft-edit:'+detail.script.id+':'+detail.script.version} script={detail.script} disabled={Boolean(busy&&busy!=='source-edit')} onBusy={v=>setBusy(old=>v?'source-edit':old==='source-edit'?null:old)} onRefresh={()=>void loadDetail(detail.script.id).catch(e=>setError(errorMessage(e,'Could not reload saved draft')))}/>}
                        {canWrite&&reviewedScriptIdentity(detail.script)&&<ScriptOpsAdaptation key={'adapt:'+detail.script.id+':'+detail.script.version} script={detail.script} disabled={Boolean(busy&&busy!=='adaptation')} onBusy={v=>setBusy(old=>v?'adaptation':old==='adaptation'?null:old)} onOpen={id=>void openNewDraft(id).catch(e=>setError(errorMessage(e,'Could not open the adaptation draft')))}/>}
                        {canManage&&Number.isSafeInteger(detail.script.currentVersionNumber)&&typeof detail.script.contentSha256==='string'&&typeof detail.script.content==='string'&&<ScriptOpsRevisionComparison key={'comparison:'+detail.script.id+':'+detail.script.currentVersionNumber} scriptId={detail.script.id} currentVersion={detail.script.currentVersionNumber} currentSha256={detail.script.contentSha256} content={detail.script.content} versions={detail.versions.map(v=>({versionNumber:Number(v.versionNumber),contentSha256:String(v.contentSha256??'')}))}/> }
                        <div
                          id="ninjamation-review"
                          className={workflow.lifecycle}
                          style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}
                        >
                          {(detail.script.status === 'draft' || detail.script.status === 'review') && (
                            <p role="status" style={{ color: colors.muted, flexBasis: '100%', margin: '0 0 3px' }}>
                              {detail.script.status === 'draft'
                                ? 'Next: send this version for review. Download unlocks after an organization admin approves it.'
                                : canManage
                                  ? 'Next: review the source and its safety findings, then approve this exact version or return it for changes.'
                                  : 'Waiting for an organization admin to review this version. No further action is needed here.'}
                            </p>
                          )}
                          {(detail.script.status==='draft'&&canWrite||detail.script.status==='review'&&canManage||detail.script.status==='approved'&&canManage)&&<label style={{display:'grid',gap:6,flexBasis:'100%',minWidth:0}}>Review note (optional)<textarea aria-label="Review note (optional)" maxLength={2000} disabled={Boolean(busy)} value={lifecycleNote} onChange={e=>setLifecycleNote(e.target.value)} placeholder="Explain what was checked or what needs to change. Do not include credentials or secrets." style={{width:'100%',minHeight:76,boxSizing:'border-box',background:'#020813',color:colors.text,border:'1px solid #334155',borderRadius:8,padding:10}}/></label>}
                          {detail.script.status === 'draft' && (
                            <button
                              data-testid="button-ninjamation-submit-review"
                              style={button}
                              onClick={() => void lifecycle('review')}
                              disabled={!canWrite || Boolean(busy)}
                            >
                              <Send size={14} />
                              Send for review
                            </button>
                          )}
                          {canManage && detail.script.status === 'review' && (
                            <>
                              <button
                                data-testid="button-ninjamation-approve"
                                style={{ ...button, background: '#166534' }}
                                onClick={() => void lifecycle('approve')}
                                disabled={Boolean(busy)}
                              >
                                <ShieldCheck size={14} />
                                Approve this version
                              </button>
                              <button
                                data-testid="button-ninjamation-reject"
                                style={{ ...secondary, color: '#fecaca' }}
                                onClick={() => void lifecycle('reject')}
                                disabled={Boolean(busy)}
                              >
                                <XCircle size={14} />
                                Return to draft
                              </button>
                            </>
                          )}
                          {canManage && detail.script.status !== 'retired' && (
                            <button
                              data-testid="button-ninjamation-retire"
                              style={{ ...secondary, color: '#fecaca' }}
                              onClick={() => void lifecycle('retire')}
                              disabled={Boolean(busy)}
                            >
                              <AlertTriangle size={14} />
                              Retire
                            </button>
                          )}
                        </div>
                        {canManage&&detail.script.status==='review'&&Number.isSafeInteger(detail.script.currentVersionNumber)&&typeof detail.script.contentSha256==='string'&&<ScriptOpsReviewWorksheet key={detail.script.id+':'+detail.script.version+':'+detail.script.contentSha256} sourceVersion={detail.script.currentVersionNumber} sha256={detail.script.contentSha256} findings={selectedFindings.length} busy={Boolean(busy)} onDecision={(decision,note)=>void lifecycle(decision,note)}/>}
                        {detail.reviews.length>0&&<section aria-label="Recorded review history" style={{marginTop:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}><h3>Recorded review history</h3><p style={{color:colors.muted,margin:0}}>Existing decisions and notes are retained with the source edition they reviewed. A previous approval does not approve a new draft.</p>{detail.reviews.slice(0,100).map(r=><article key={r.id} style={{borderTop:'1px solid #334155',paddingTop:8}}><strong>{String(r.decision).replaceAll('_',' ')} — {detail.versions.find(v=>v.id===r.scriptVersionId)?'Source version '+detail.versions.find(v=>v.id===r.scriptVersionId)?.versionNumber:'Historical source edition'}{r.scriptVersionId===detail.script.scriptVersionId?' (current edition)':''}</strong><p style={{color:colors.muted,margin:'4px 0'}}>{date(r.createdAt)}</p><p style={{whiteSpace:'pre-wrap',margin:'4px 0'}}>{r.note||'No note recorded.'}</p></article>)}</section>}
                        <div
                          style={{
                            marginTop: 18,
                            display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fit,minmax(260px,1fr))',
                            gap: 12,
                          }}
                        >
                          <section style={{ background: '#020813', borderRadius: 12, padding: 13 }}>
                            <h3>
                              <ShieldCheck size={16} /> Safety analysis
                            </h3>
                            {selectedFindings.length === 0 ? (
                              <p
                                data-testid="text-ninjamation-analysis-clean"
                                style={{ color: colors.green }}
                              >
                                <CheckCircle2 size={14} /> No known safety issue was found. Human
                                review remains required.
                              </p>
                            ) : (
                              selectedFindings.map((finding: Row, index: number) => (
                                <p
                                  key={`${finding.code}-${index}`}
                                  style={{
                                    color:
                                      finding.severity === 'critical' ? '#fca5a5' : colors.amber,
                                  }}
                                >
                                  <strong>Safety finding</strong> · {finding.message}
                                </p>
                              ))
                            )}
                          </section>
                          <details style={{ background: '#020813', borderRadius: 12, padding: 13 }}>
                            <summary style={{ cursor: 'pointer', fontWeight: 800 }}>
                              <GitBranch size={16} /> Technical source details
                            </summary>
                            <p style={{ color: colors.muted, overflowWrap: 'anywhere' }}>
                              {detail.script.sourceRepository || 'OperatorOS authored'}
                              {detail.script.sourcePath ? ` / ${detail.script.sourcePath}` : ''}
                            </p>
                            <p>
                              <small style={{ color: colors.muted }}>Commit</small>
                              <br />
                              <code style={{ overflowWrap: 'anywhere' }}>
                                {detail.script.sourceCommit || 'not applicable'}
                              </code>
                            </p>
                            <p>
                              <small style={{ color: colors.muted }}>Blob</small>
                              <br />
                              <code style={{ overflowWrap: 'anywhere' }}>
                                {detail.script.sourceBlobSha || 'not applicable'}
                              </code>
                            </p>
                          </details>
                        </div>
                        <ScriptOpsNativeDownloadHistory rows={detail.downloads} versions={detail.versions} current={Number(detail.script.currentVersionNumber)}/>
                        <details id="scriptops-version-history" tabIndex={-1} style={{ marginTop: 14 }}>
                          <summary style={{ cursor: 'pointer', fontWeight: 800 }}>
                            <History size={14} /> Revision and update history ({detail.versions.length}
                            )
                          </summary>
                          <div style={{ display: 'grid', gap: 7, marginTop: 10 }}>
                            {detail.versions.map((version) => (
                              <div
                                key={version.id}
                                style={{ background: '#020813', padding: 10, borderRadius: 9 }}
                              >
                                Revision {version.versionNumber} · {version.safetyStatus} · {date(version.createdAt)}
                                <details style={{ marginTop: 5 }}><summary>Technical file details</summary><code>{String(version.contentSha256).slice(0, 20)}…</code></details>
                              </div>
                            ))}
                            {detail.syncHistory.map((item, index) => (
                              <div
                                key={`${item.createdAt}-${index}`}
                                style={{ background: '#020813', padding: 10, borderRadius: 9 }}
                              >
                                {item.action} · {item.sourcePath} · {date(item.createdAt)}
                              </div>
                            ))}
                          </div>
                        </details>
                      </>
                    )}
                  </article>
                </div>
                {canManage&&canWrite&&<div id="scriptops-independent-review" tabIndex={-1}><ScriptOpsIndependentBatch disabled={Boolean(busy)} onRecorded={()=>void loadLibrary().catch(caught=>setError(errorMessage(caught,'Review queue changed; refresh the library')))}/></div>}
              </section>
            )}

            {active === 'generate' && (
              <section
                id="ninjamation-generations"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,340px),1fr))',
                  gap: 14,
                }}
              >
                <article style={card}>
                  <span
                    style={{
                      color: colors.violet,
                      fontWeight: 900,
                      letterSpacing: '.12em',
                      fontSize: 11,
                    }}
                  >
                    REVIEW-READY SCRIPT CREATION
                  </span>
                  <h2>Forge a defensive draft</h2>
                  <p style={{ color: colors.muted }}>
                    Describe the task and create a PowerShell, Python, Batch, or Bash draft. Every
                    draft is saved with safety checks and must be reviewed before anyone can download it.
                  </p>
                  {!canWrite ? (
                    <div
                      data-testid="ninjamation-generation-read-only"
                      style={{ padding: 18, borderRadius: 12, border: '1px solid #fbbf2455', background: '#78350f22' }}
                    >
                      <h3>Contributor access required</h3>
                      <p style={{ color: colors.muted, marginBottom: 0 }}>
                        You can review existing scripts, but this access level cannot create an AI-assisted draft.
                      </p>
                    </div>
                  ) : workspace?.access.limits?.aiGeneration ? (
                    <form onSubmit={generateScript} style={{ display: 'grid', gap: 10 }}>
                      <label>
                        Name (optional)
                        <input
                          aria-label="Generated script name"
                          value={generation.name}
                          onChange={(e) => setGeneration({ ...generation, name: e.target.value })}
                          style={input}
                        />
                      </label>
                      <label>
                        Format
                        <select
                          aria-label="AI script format"
                          value={generation.language}
                          onChange={(e) =>
                            setGeneration({ ...generation, language: e.target.value })
                          }
                          style={input}
                        >
                          {languages.map((value) => (
                            <option key={value}>{value}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Describe the automation
                        <textarea
                          data-testid="textarea-ninjamation-prompt"
                          aria-label="Automation description"
                          value={generation.prompt}
                          onChange={(e) => setGeneration({ ...generation, prompt: e.target.value })}
                          style={{ ...input, minHeight: 150, resize: 'vertical' }}
                          minLength={10}
                          maxLength={2000}
                          required
                        />
                      </label>
                      <button
                        data-testid="button-ninjamation-generate"
                        style={button}
                        disabled={busy === 'generate'}
                      >
                        {busy === 'generate' ? <Loader2 size={15} /> : <Bot size={15} />}Generate
                        unapproved draft
                      </button>
                    </form>
                  ) : (
                    <div
                      style={{
                        padding: 18,
                        borderRadius: 12,
                        border: '1px solid #fbbf2455',
                        background: '#78350f22',
                      }}
                    >
                      <h3>AI drafting is a Pro feature</h3>
                      <p style={{ color: colors.muted }}>
                        The script library remains available. Upgrade to Pro in OperatorOS to
                        create AI-assisted drafts.
                      </p>
                      <a href="/app/billing" style={{ ...button, textDecoration: 'none' }}>
                        Review OperatorOS plans
                      </a>
                    </div>
                  )}
                </article>
                <article style={card}>
                  <h2>What Script Ops protects</h2>
                  {[
                    'Checks the draft format before saving it',
                    'Does not store your full request text',
                    'Flags possible secrets and dangerous patterns',
                    'Counts monthly usage only when a draft is accepted',
                    'Prevents duplicate drafts after a lost response',
                    'Clearly stops when the creation service is unavailable',
                    'Requires human review before approved download',
                    'Never executes a script',
                  ].map((item) => (
                    <p key={item} style={{ display: 'flex', gap: 8, color: colors.muted,margin:'8px 0',fontSize:13,lineHeight:1.45 }}>
                      <Check size={15} color={colors.green} />
                      {item}
                    </p>
                  ))}
                </article>
              </section>
            )}

            {active === 'sync' && (
              <section id="ninjamation-sync" style={{ display: 'grid', gap: 14 }}>
                <article
                  style={{
                    ...card,
                    display: 'flex',
                    gap: 14,
                    alignItems: 'center',
                    flexWrap: 'wrap',
                  }}
                >
                  <GitBranch size={26} color={colors.blueSoft} />
                  <div style={{ flex: 1, minWidth: 'min(100%, 220px)' }}>
                    <h2 style={{ margin: '0 0 5px' }}>Refresh the AutomationPacks library</h2>
                    <p style={{ margin: 0, color: colors.muted }}>
                      Bring in new and updated scripts, restore files that return, and mark removed files unavailable without deleting their history.
                    </p>
                  </div>
                  <button
                    data-testid="button-ninjamation-sync"
                    style={{ ...button, opacity: canManage ? 1 : .5 }}
                    onClick={() => void queueSync()}
                    disabled={!canManage || busy === 'sync'}
                  >
                    {busy === 'sync' ? <Loader2 size={15} /> : <RefreshCw size={15} />}Queue
                    incremental sync
                  </button>
                </article>
                {!canManage && (
                  <div role="status" style={{ ...card, borderColor: '#fbbf2455', color: '#fde68a' }}>
                    An organization administrator manages shared catalog refreshes and retries. You can review the sync history below.
                  </div>
                )}
                <div style={{ display: 'grid', gap: 9 }}>
                  {!Array.isArray(workspace.syncRuns)?<p role="status">Library update history is unavailable. Refresh the workspace to review retained runs.</p>:workspace.syncRuns.length === 0 ? (
                    <EmptyState
                      title="No sync history"
                      description="Queue the initial allowlisted catalog synchronization."
                    />
                  ) : (
                    workspace?.syncRuns.map((run) => (
                      <article
                        key={run.id}
                        style={{
                          ...card,
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,115px),1fr))',
                          gap: 10,
                          alignItems: 'center',
                        }}
                      >
                        <div>
                          <strong>
                            {String(run.resolvedCommit || run.requestedCommit || 'Commit unavailable').slice(
                              0,
                              12,
                            )}
                          </strong>
                          <small style={{ display: 'block', color: colors.muted }}>
                            {date(run.createdAt)}
                          </small>
                          <span style={badge(run.status)}>{run.status}</span>
                        </div>
                        {[
                          ['Found', run.discoveredCount],
                          ['New', run.createdCount],
                          ['Updated', run.updatedCount],
                          ['Same', run.unchangedCount],
                          ['Restored', run.restoredCount],
                          ['Deprecated', run.deprecatedCount],
                        ].map(([label, value]) => (
                          <div key={String(label)}>
                            <small style={{ color: colors.muted }}>{label}</small>
                            <strong style={{ display: 'block' }}>{typeof value==='number'&&Number.isFinite(value)?value:'—'}</strong>
                          </div>
                        ))}
                        {run.status === 'failed' && (
                          <button
                            style={secondary}
                            onClick={() => void retrySync(run.id)}
                            disabled={!canManage || busy === `retry:${run.id}`}
                          >
                            <RefreshCw size={14} />
                            Retry
                          </button>
                        )}
                      </article>
                    ))
                  )}
                </div>
              </section>
            )}

            {active === 'account' && (
              <section
                id="ninjamation-account"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,320px),1fr))',
                  gap: 14,
                }}
              >
                {accountError?<ErrorState title="Account and usage unavailable" description={accountError} action={<button type="button" style={secondary} disabled={accountLoading} onClick={()=>void readAccount()}>Retry account</button>}/>:accountLoading||!account ? (
                  <LoadingState label="Loading account and usage" />
                ) : (
                  <>
                    <article style={card}>
                      <Star color={colors.blueSoft} />
                      <h2>{account.profile.name || account.profile.email}</h2>
                      <p style={{ color: colors.muted }}>{account.profile.email}</p>
                      <span style={badge(applicationStack ? 'active' : account.access.plan)}>{applicationStack ? 'Application Stack' : `${account.access.plan} plan`}</span>
                      <p style={{ color: colors.muted }}>
                        {applicationStack
                          ? 'Script Ops is fully unlocked for this organization through Application Stack. Subscription and team access are managed in OperatorOS.'
                          : 'Your profile, organization access, grandfathered plan, and billing are managed in OperatorOS.'}
                      </p>
                    </article>
                    <article style={card}>
                      <h2>Current period</h2>
                      <p>
                        Downloads <strong>{account.usage?.downloadCount ?? '—'}</strong>
                        {account.access.limits.monthlyDownloads === null
                          ? ' / unlimited'
                          : ` / ${account.access.limits.monthlyDownloads}`}
                      </p>
                      <p>
                        Generations <strong>{account.usage?.generationCount ?? '—'}</strong>
                        {account.access.limits.monthlyGenerations === null
                          ? ' / unlimited'
                          : ` / ${account.access.limits.monthlyGenerations}`}
                      </p>
                      <a
                        href={account.billingManagementPath}
                        style={{ ...button, textDecoration: 'none' }}
                      >
                        Manage billing in OperatorOS
                      </a>
                    </article>
                    <article style={card}>
                      <h2>Generation history</h2>
                      {account.generationHistory.length === 0 ? (
                        <p style={{ color: colors.muted }}>No generated scripts yet.</p>
                      ) : (
                        account.generationHistory.slice(0, 8).map((row: Row) => (
                          <div key={row.id} style={{ color: colors.muted, marginBottom: 9 }}>
                            AI-assisted {row.language} draft · {date(row.createdAt)}
                            <details><summary>Technical details</summary>{row.provider}/{row.model} · {row.tokenCount} usage units</details>
                          </div>
                        ))
                      )}
                    </article>
                  </>
                )}
              </section>
            )}

            {active === 'admin' && (
              <section id="ninjamation-admin" style={{ display: 'grid', gap: 14 }}>
                {!canManage ? (
                  <EmptyState
                    title="Administrator access required"
                    description="An organization owner or administrator manages source schedules, review policy, and administrative script drafts."
                  />
                ) : adminError?<ErrorState title="Administration unavailable" description={adminError} action={<button type="button" style={secondary} disabled={adminLoading} onClick={()=>void readAdmin()}>Retry administration</button>}/>:adminLoading||!admin ? (
                  <LoadingState label="Loading Script Ops administration" />
                ) : (
                  <>
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))',
                        gap: 12,
                      }}
                    >
                      {Object.entries(admin.stats).map(([label, value]) => (
                        <article key={label} style={card}>
                          <strong style={{ fontSize: 28 }}>{String(value)}</strong>
                          <span
                            style={{
                              display: 'block',
                              color: colors.muted,
                              textTransform: 'capitalize',
                            }}
                          >
                            {label.replace(/([A-Z])/g, ' $1')}
                          </span>
                        </article>
                      ))}
                    </div>
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,360px),1fr))',
                        gap: 14,
                      }}
                    >
                      <article style={card}>
                        <h2>
                          <Users size={17} /> Users and access
                        </h2>
                        <p style={{ color: colors.muted }}>
                          Script Ops uses organization membership and application access managed in
                          OperatorOS. Subscription and billing changes happen there.
                        </p>
                        {admin.users.map((user: Row) => (
                          <div
                            key={user.id}
                            style={{ padding: '9px 0', borderBottom: `1px solid ${colors.border}` }}
                          >
                            <strong>{user.email}</strong>
                            <small style={{ display: 'block', color: colors.muted }}>
                              {user.role} · {user.accessLevel || 'standard'} access · {applicationStack ? 'Application Stack' : `${user.plan} plan`}
                            </small>
                          </div>
                        ))}
                        <a
                          href={admin.management.users}
                          style={{ ...button, textDecoration: 'none', marginTop: 12 }}
                        >
                          Manage in OperatorOS
                        </a>
                      </article>
                      <article style={card}>
                        <h2>
                          <RefreshCw size={17} /> Background sync
                        </h2>
                        <p style={{ color: colors.muted }}>
                          Recurrence uses the shared scheduler and job retry/dead-letter system. It
                          never spawns a shell or executes imported content.
                        </p>
                        {admin.schedules.length === 0 ? (
                          <p style={{ color: colors.muted }}>
                            No automatic sync schedule configured.
                          </p>
                        ) : (
                          admin.schedules.map((row: Row) => (
                            <p key={row.id}>
                              {row.enabled ? 'Enabled' : 'Disabled'} · every{' '}
                              {Math.round(row.intervalSeconds / 3600)}h · next {date(row.nextRunAt)}
                            </p>
                          ))
                        )}
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          <button style={button} onClick={() => void setSchedule(true)}>
                            <Check size={14} />
                            Enable daily
                          </button>
                          <button style={secondary} onClick={() => void setSchedule(false)}>
                            <XCircle size={14} />
                            Disable
                          </button>
                        </div>
                      </article>
                      <article style={card}>
                        <h2>
                          <Plus size={17} /> Admin script draft
                        </h2>
                        <form onSubmit={createManual} style={{ display: 'grid', gap: 8 }}>
                          <input
                            data-testid="input-ninjamation-name"
                            aria-label="Script name"
                            value={manual.name}
                            onChange={(e) => setManual({ ...manual, name: e.target.value })}
                            style={input}
                            placeholder="Script name"
                            required
                          />
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                            <select
                              data-testid="select-ninjamation-language"
                              aria-label="Script language"
                              value={manual.language}
                              onChange={(e) => setManual({ ...manual, language: e.target.value })}
                              style={input}
                            >
                              {languages.map((value) => (
                                <option key={value}>{value}</option>
                              ))}
                            </select>
                            <select
                              data-testid="select-ninjamation-risk"
                              aria-label="Risk tier"
                              value={manual.riskTier}
                              onChange={(e) => setManual({ ...manual, riskTier: e.target.value })}
                              style={input}
                            >
                              <option>low</option>
                              <option>medium</option>
                              <option>high</option>
                            </select>
                          </div>
                          <textarea
                            data-testid="textarea-ninjamation-content"
                            aria-label="Script source"
                            value={manual.content}
                            onChange={(e) => setManual({ ...manual, content: e.target.value })}
                            style={{ ...input, minHeight: 120 }}
                            required
                          />
                          <button type="submit" data-testid="button-ninjamation-save" style={button}>
                            <Save size={14} />
                            Create draft
                          </button>
                        </form>
                      </article>
                    </div>
                  </>
                )}
              </section>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
