'use client';

import CoreSuiteSection from './CoreSuiteSection';
import StudyForgeExamWorkday from './StudyForgeExamWorkday';
import StudyForgeLearningDesk from './StudyForgeLearningDesk';
import StudyForgeFlashcardFocus from './StudyForgeFlashcardFocus';
import StudyForgeFlashcardReviewPlan from './StudyForgeFlashcardReviewPlan';
import StudyForgeQuizWorkbench from './StudyForgeQuizWorkbench';
import StudyForgeRemediationProgress from './StudyForgeRemediationProgress';
import StudyForgePlanWorkday from './StudyForgePlanWorkday';
import StudyForgeRecallDesk from './StudyForgeRecallDesk';
import StudyForgeFolderWorkbench from './StudyForgeFolderWorkbench';

import React, { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive, BookMarked, Brain, CalendarClock, Check, ChevronLeft,
  Copy, Download, FileText, FolderPlus, Gauge, GraduationCap,
  Layers3, RefreshCw, RotateCcw, Sparkles, Trash2, Trophy,
} from 'lucide-react';
import { moduleShellApi } from '@/lib/auth';
import { useAuth } from '../AuthProvider';
import { useTenant } from '../TenantProvider';
import { cardStyle, radius, semantic, space } from '@/lib/design-tokens';
import CoreSuiteWorkdayBrief from './CoreSuiteWorkdayBrief';
import { buildStudyForgeWorkflowFocus } from '@/lib/companion-workflow';
import { ErrorState, LoadingState } from '@/components/ExperiencePrimitives';
import quality from './CreativeWorkspaceQuality.module.css';

type Item = Record<string, any>;
type CompleteWorkspace = {
  preferences: Item;
  plan: { plan: 'free' | 'pro' | 'tutor'; limits: Item; source: string };
  usage: { generationCount: number; quizAttemptCount: number };
  metrics: { activeSets: number; totalStudyMinutes: number; cardsReviewed: number; averageQuizScore: number | null; currentStreak: number; longestStreak: number };
  folders: Item[];
  sets: Item[];
  countdowns: Item[];
  activity: Item[];
  quizTrend: Item[];
};

const shellCard: React.CSSProperties = {
  ...cardStyle,
  background: 'linear-gradient(145deg,rgba(20,17,38,.96),rgba(9,13,28,.96))',
  border: '1px solid rgba(139,92,246,.22)',
  boxShadow: '0 18px 45px rgba(0,0,0,.2)',
};
const input: React.CSSProperties = {
  width: '100%', boxSizing: 'border-box', background: '#090d1c', color: semantic.text,
  border: '1px solid rgba(148,163,184,.25)', borderRadius: radius.sm, padding: '10px 12px',
};
const primary: React.CSSProperties = {
  border: 0, borderRadius: radius.sm, background: 'linear-gradient(135deg,#8b5cf6,#2563eb)',
  color: '#fff', padding: '10px 14px', fontWeight: 750, cursor: 'pointer',
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 7,
};
const quiet: React.CSSProperties = {
  ...primary, background: 'rgba(15,23,42,.72)', border: '1px solid rgba(148,163,184,.24)', color: semantic.text,
};
const grid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,220px),1fr))', gap: 12, minWidth: 0 };
const actionGrid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,154px),1fr))', gap: 8, minWidth: 0 };
const studyHero: React.CSSProperties = { ...shellCard, display: 'grid', gap: 14, minWidth: 0, padding: 'clamp(14px,3vw,28px)', background: 'linear-gradient(100deg,#0b1024f7 12%,#19152bd9 64%,#201c46b8),url(/app-brand/studyforge-ai-hero.webp) center/cover #14122b', borderColor: '#8070ce', overflowWrap: 'anywhere' };
const topLabel: React.CSSProperties = { color: '#c4b5fd', fontSize: 11, letterSpacing: '.14em', fontWeight: 850, textTransform: 'uppercase' };
const actionButton: React.CSSProperties = { ...quiet, display: 'grid', justifyItems: 'start', textAlign: 'left', alignContent: 'start', minHeight: 96, minWidth: 0, width: '100%', padding: 12, gap: 7, overflowWrap: 'anywhere' };
const READ_ONLY_MESSAGE = 'Your StudyForge AI access is read-only. Ask an organization owner or administrator for edit access.';

function mutationKey(prefix: string) {
  return `${prefix}:${Date.now()}:${crypto.randomUUID()}`;
}

function Panel({ id, eyebrow, title, description, children }: { id: string; eyebrow: string; title: string; description: string; children: React.ReactNode }) {
  return <section id={id} tabIndex={-1} style={{ scrollMarginTop: 18, marginBottom: 28 }}>
    <div style={{ color: '#a78bfa', textTransform: 'uppercase', letterSpacing: '.14em', fontSize: 11, fontWeight: 800 }}>{eyebrow}</div>
    <h2 style={{ fontSize: 24, margin: '5px 0' }}>{title}</h2>
    <p style={{ color: semantic.textMuted, margin: '0 0 14px', maxWidth: 820 }}>{description}</p>
    {children}
  </section>;
}

type StudyForgeCompleteWorkspaceProps = { routePath?: string; view?: string; hrefFor?: (path: string) => string; canWrite?: boolean };

export default function StudyForgeCompleteWorkspace(props: StudyForgeCompleteWorkspaceProps) {
  const { user } = useAuth();
  const { activeTenant } = useTenant();
  const scope = JSON.stringify([user?.id, activeTenant?.id ?? user?.currentTenantId, props.view, props.canWrite]);
  return <StudyForgeCompleteWorkspaceContent key={scope} {...props} />;
}

function StudyForgeCompleteWorkspaceContent({ routePath = '', view = 'overview', hrefFor = path => path, canWrite = true }: StudyForgeCompleteWorkspaceProps) {
  const { user }=useAuth();const { activeTenant }=useTenant();const studyTenant=activeTenant?.id??user?.currentTenantId;
  const [workspace, setWorkspace] = useState<CompleteWorkspace | null>(null);
  const [selected, setSelected] = useState<Item | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(false);
  const lifetime = useRef({ mounted: true, selection: 0, load: 0 });
  useEffect(() => {
    lifetime.current.mounted = true;
    const current = lifetime.current;
    return () => { current.mounted = false; current.selection += 1; current.load += 1; };
  }, []);

  const closeSelected = () => {
    lifetime.current.selection += 1;
    setSelected(null);
    setOpening(false);
    setError(null);
  };

  const load = useCallback(async () => {
    if (!lifetime.current.mounted) return;
    const request = ++lifetime.current.load;
    const current = () => lifetime.current.mounted && request === lifetime.current.load;
    setLoading(true);
    setError(null);
    try {
      const next = await moduleShellApi.studyforge.completeWorkspace() as CompleteWorkspace;
      if (current()) setWorkspace(next);
    } catch (cause: any) { if (current()) setError(cause?.message || 'Could not load the complete learning workspace.'); }
    finally { if (current()) setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const act = async (action: () => Promise<unknown>, options: { reloadSelected?: string; clearSelected?: boolean } = {}) => {
    if (!canWrite) {
      setError(READ_ONLY_MESSAGE);
      return;
    }
    const selection = lifetime.current.selection;
    const current = () => lifetime.current.mounted && selection === lifetime.current.selection;
    setBusy(true); setError(null);
    try {
      await action();
      if (!lifetime.current.mounted) return;
      await load();
      if (!current()) return;
      if (options.clearSelected) closeSelected();
      else if (options.reloadSelected) {
        const next = await moduleShellApi.studyforge.completeSet(options.reloadSelected) as Item;
        if (current()) setSelected(next);
      }
    } catch (cause: any) { if (current()) setError(cause?.message || 'The learning action could not be completed.'); }
    finally { if (lifetime.current.mounted) setBusy(false); }
  };

  const open = async (id: string) => {
    const selection = ++lifetime.current.selection;
    const current = () => lifetime.current.mounted && selection === lifetime.current.selection;
    setOpening(true); setError(null);
    try {
      const next = await moduleShellApi.studyforge.completeSet(id) as Item;
      if (!current()) return;
      setSelected(next);
      document.getElementById('studyforge-set-workspace')?.scrollIntoView({ behavior: 'smooth' });
    } catch (cause: any) {
      if (current()) setError(`${cause?.message || 'Could not load this study set.'} The requested set was not opened.${selected ? ` Still viewing the previously opened set: ${selected.title}.` : ' Choose a study set to retry.'}`);
    }
    finally { if (current()) setOpening(false); }
  };

  useEffect(() => {
    const match = routePath.match(/^\/sets\/([0-9a-f-]{36})(?:\/|$)/i);
    lifetime.current.selection += 1;
    setOpening(false);
    setError(null);
    if (match && selected?.id !== match[1]) void open(match[1]);
    else if (!match) setSelected(null);
    return () => { lifetime.current.selection += 1; };
  // Opening is intentionally keyed only to the canonical deep-link path.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routePath]);

  return <div className={quality.workspace} data-testid="studyforge-phase33-complete" data-can-write={canWrite ? 'true' : 'false'} style={{ marginBottom: 28, minHeight: 0 }}>
    {error && workspace && <div role="alert" style={{ ...shellCard, borderColor: 'rgba(248,113,113,.7)', color: '#fecaca', marginBottom: 16 }}>{error}</div>}
    {opening && <div role="status" aria-live="polite" style={{ ...shellCard, marginBottom: 16 }}>Opening the requested study set.{selected ? ` The previously opened set, ${selected.title}, remains visible with learning actions disabled.` : ''}</div>}
    {!canWrite && <div role="status" data-testid="studyforge-complete-read-only" style={{ ...shellCard, borderColor: 'rgba(196,181,253,.55)', color: '#ddd6fe', marginBottom: 16 }}>Saved study sets, review sheets, flashcards, quiz questions, progress history, and allowed downloads remain available. Read-only access cannot save answers, study sessions, preferences, folders, countdowns, or changes to a set.</div>}
    {!workspace ? error ? <ErrorState title="Study workspace unavailable" description={error} action={<button type="button" style={quiet} disabled={loading} onClick={() => void load()}>Try again</button>} /> : <LoadingState label="Loading complete StudyForge learning records." /> : <>
      {view === 'settings' && !workspace.preferences.onboardingComplete && <Onboarding busy={busy || opening} act={act} canWrite={canWrite} />}
      {view === 'overview' && <CompleteDashboard workspace={workspace} hrefFor={hrefFor} canWrite={canWrite} />}
      {view === 'sets' && selected && <SetWorkspace key={selected.id} set={selected} plan={workspace.plan} busy={busy || opening} act={act} close={closeSelected} canWrite={canWrite} />}
      {view === 'sets' && studyTenant && <StudyForgeFolderWorkbench key={studyTenant} tenantId={studyTenant} sets={workspace.sets as any} folders={workspace.folders as any} canWrite={canWrite} disabled={busy||opening||loading}
        onRefresh={()=>void load()} onFolderChanged={folder=>setWorkspace(current=>current?{...current,folders:current.folders.map(old=>old.id===folder.id&&old.version===folder.version-1?{...old,...folder}:old)}:current)} onChanged={rows=>{const apply=(s:Item)=>{const r=rows.find(item=>item.setId===s.id);return r&&s.version===r.version-1?{...s,folderId:r.folderId,version:r.version}:s;};setWorkspace(current=>current?{...current,sets:current.sets.map(apply)}:current);setSelected(current=>{if(!current)return current;const r=rows.find(item=>item.setId===current.id);return r&&current.version!==r.version-1?null:apply(current);});}}/>}
      {view === 'sets' && <Organizer workspace={workspace} busy={busy || opening} act={act} open={open} canWrite={canWrite} />}
      {view === 'sets' && <SetCreator workspace={workspace} busy={busy || opening} act={act} canWrite={canWrite} />}
      {view === 'sessions' && <Countdowns workspace={workspace} busy={busy || opening} act={act} canWrite={canWrite} hrefFor={hrefFor} onChanged={row=>setWorkspace(current=>current?{...current,countdowns:current.countdowns.map(c=>c.id===row.id?row:c)}:current)} />}
      {view === 'settings' && <Account workspace={workspace} />}
    </>}
  </div>;
}

function Onboarding({ busy, act, canWrite }: { busy: boolean; act: (action: () => Promise<unknown>) => Promise<void>; canWrite: boolean }) {
  const [zone, setZone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  const [difficulty, setDifficulty] = useState('medium');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void act(() => moduleShellApi.studyforge.savePreferences({ timeZone: zone, defaultDifficulty: difficulty, dailyGoalMinutes: 30, onboardingComplete: true }));
  };
  return <Panel id="studyforge-onboarding" eyebrow="Start here" title="Set your learning rhythm" description="Choose your local time zone and default depth. These preferences drive date-only exam countdowns and streaks without changing OperatorOS identity or billing.">
    <form onSubmit={submit} style={{ ...shellCard, ...grid }}>
      <label>Time zone<input aria-label="Time zone" value={zone} onChange={(event) => setZone(event.target.value)} style={{ ...input, marginTop: 6 }} /></label>
      <label>Default difficulty<select aria-label="Default difficulty" value={difficulty} onChange={(event) => setDifficulty(event.target.value)} style={{ ...input, marginTop: 6 }}><option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option></select></label>
      <button disabled={busy || !canWrite} style={primary}><GraduationCap size={16} /> Activate workspace</button>
    </form>
  </Panel>;
}

function CompleteDashboard({ workspace, hrefFor, canWrite }: { workspace: CompleteWorkspace; hrefFor: (path: string) => string;canWrite:boolean }) {
  const brief = buildStudyForgeWorkflowFocus(workspace);
  const metrics = [
    ['Active sets', workspace.metrics.activeSets, Layers3],
    ['Study minutes', workspace.metrics.totalStudyMinutes, Gauge],
    ['Cards reviewed', workspace.metrics.cardsReviewed, BookMarked],
    ['Average quiz', workspace.metrics.averageQuizScore === null ? '—' : `${workspace.metrics.averageQuizScore}%`, Brain],
    ['Current streak', `${workspace.metrics.currentStreak} days`, Trophy],
    ['Longest streak', `${workspace.metrics.longestStreak} days`, Sparkles],
  ] as const;
  return <Panel id="studyforge-dashboard" eyebrow="Your learning progress" title="Your study command center" description="See your saved study sets, completed sessions, quiz results, exam countdowns, and learning streak at a glance.">
    <header style={{...studyHero,marginBottom:16}} aria-label="StudyForge learning workspace">
      <div style={{display:'flex',alignItems:'center',gap:12,minWidth:0}}><img src="/app-brand/studyforge-ai-mark.svg" alt="" width={45} height={45} style={{flexShrink:0}}/><div><div style={topLabel}>StudyForge AI / Learning workspace</div><h3 style={{fontSize:'clamp(22px,4vw,36px)',margin:'4px 0'}}>Learn with a repeatable routine.</h3></div></div>
      <p style={{maxWidth:680,lineHeight:1.6,margin:0,color:'#ede9fe'}}>Open your saved learning material, practice what you know, test your recall, and plan your next session. Your personal learning history connects the work.</p>
      <div style={{display:'flex',flexWrap:'wrap',gap:8}}><a href={hrefFor('/sets')} style={{...primary,textDecoration:'none',minHeight:44}}><BookMarked size={17}/> Open study library</a><a href={hrefFor('/sessions')} style={{...quiet,textDecoration:'none',minHeight:44}}><CalendarClock size={17}/> Plan study sessions</a></div>
    </header>
    <div style={{ marginBottom: 16 }}>
      <CoreSuiteWorkdayBrief moduleId="studyforge-ai" eyebrow="Next best learning actions" brief={brief} hrefFor={hrefFor} />
    </div>
    <CoreSuiteSection title="Study plan and deliverables" description="Review the material and practice options for your next session.">
      <StudyForgeLearningDesk sets={workspace.sets} countdowns={workspace.countdowns} canWrite={canWrite} hrefFor={hrefFor}/>
</CoreSuiteSection>
    <div className={quality.metrics}>{metrics.map(([label, value, Icon]) => <article key={label} style={{ ...shellCard, position: 'relative', overflow: 'hidden' }}>
      <Icon size={18} color="#a78bfa" /><div style={{ color: semantic.textMuted, fontSize: 13, marginTop: 12 }}>{label}</div><strong style={{ fontSize: 26, display: 'block', marginTop: 4 }}>{value}</strong>
    </article>)}</div>
  </Panel>;
}

function Organizer({ workspace, busy, act, open, canWrite }: { workspace: CompleteWorkspace; busy: boolean; act: (action: () => Promise<unknown>) => Promise<void>; open: (id: string) => Promise<void>; canWrite: boolean }) {
  const [folderName, setFolderName] = useState('');
  const createFolder = (event: FormEvent) => {
    event.preventDefault();
    void act(async () => { await moduleShellApi.studyforge.createFolder({ name: folderName }); setFolderName(''); });
  };
  return <Panel id="studyforge-sets" eyebrow="Library" title="Folders and study sets" description="Organize complete sets, reopen archived work, and continue exactly where you stopped.">
    <form onSubmit={createFolder} style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
      <input aria-label="New folder name" value={folderName} onChange={(event) => setFolderName(event.target.value)} maxLength={160} placeholder="New folder" style={{ ...input, width: 'min(100%,260px)' }} />
      <button disabled={busy || !canWrite || !folderName.trim()} style={quiet}><FolderPlus size={15} /> Add folder</button>
    </form>
    <div style={{ display: 'flex', gap: 7, overflowX: 'auto', marginBottom: 14 }}>
      {workspace.folders.length ? workspace.folders.map((folder) => <span key={folder.id} style={{ ...quiet, cursor: 'default', whiteSpace: 'nowrap' }}>{folder.name}</span>) : <span style={{ color: semantic.textMuted }}>No folders yet.</span>}
    </div>
    <div style={grid}>{workspace.sets.length ? workspace.sets.map((set) => <button key={set.id} onClick={() => void open(set.id)} disabled={busy} style={{ ...shellCard, textAlign: 'left', color: semantic.text, cursor:'pointer',minWidth:0,overflowWrap:'anywhere' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}><strong>{set.title}</strong><span style={{ color: set.status === 'active' ? '#86efac' : '#fbbf24', fontSize: 12 }}>{set.status}</span></div>
      <p style={{ color: semantic.textMuted, minHeight: 38 }}>{set.summary}</p>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', overflowWrap: 'anywhere', color: '#c4b5fd', fontSize: 12 }}><span>{workspace.folders.find(folder=>folder.id===set.folderId)?.name??'Unfiled'}</span><span>{set.course || 'General'}</span><span>{set.difficulty}</span><span>Quality {set.qualityScore}</span></div>
    </button>) : <div style={shellCard}>Create your first complete study set from the notes below.</div>}</div>
  </Panel>;
}

function SetCreator({ workspace, busy, act, canWrite }: { workspace: CompleteWorkspace; busy: boolean; act: (action: () => Promise<unknown>) => Promise<void>; canWrite: boolean }) {
  const [title, setTitle] = useState('');
  const [course, setCourse] = useState('');
  const [notes, setNotes] = useState('');
  const [folderId, setFolderId] = useState('');
  const [difficulty, setDifficulty] = useState(workspace.preferences.defaultDifficulty || 'medium');
  const [examDate, setExamDate] = useState('');
  const [generationMode, setGenerationMode] = useState<'auto' | 'ai' | 'deterministic'>('auto');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void act(async () => {
      await moduleShellApi.studyforge.createCompleteSet({ title, course: course || null, notes, folderId: folderId || null, difficulty, examDate: examDate || null, generationMode, idempotencyKey: mutationKey('studyforge-set') });
      setTitle(''); setCourse(''); setNotes(''); setExamDate('');
    });
  };
  return <Panel id="studyforge-new-set" eyebrow="Build a complete set" title="Turn notes into a full learning system" description="Paste your notes once to create and save a summary, key terms, flashcards, multiple-choice and short-answer questions, a review sheet, and a personalized plan. Auto mode uses AI when it is available and the built-in generator otherwise.">
    <form onSubmit={submit} style={{ ...shellCard, display: 'grid', gap: 12 }}>
      <div style={grid}>
        <label>Set title<input value={title} onChange={(event) => setTitle(event.target.value)} required maxLength={200} style={{ ...input, marginTop: 6 }} placeholder="Network fundamentals final" /></label>
        <label>Course<input value={course} onChange={(event) => setCourse(event.target.value)} maxLength={160} style={{ ...input, marginTop: 6 }} placeholder="NET-201" /></label>
        <label>Folder<select value={folderId} onChange={(event) => setFolderId(event.target.value)} style={{ ...input, marginTop: 6 }}><option value="">No folder</option>{workspace.folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}</select></label>
      </div>
      <textarea aria-label="Raw study notes" value={notes} onChange={(event) => setNotes(event.target.value)} required minLength={8} maxLength={100000} rows={8} style={input} placeholder="Paste your raw notes here…" />
      <div style={grid}>
        <label>Difficulty<select value={difficulty} onChange={(event) => setDifficulty(event.target.value)} style={{ ...input, marginTop: 6 }}><option value="easy">Easy · 20 min/day</option><option value="medium">Medium · 35 min/day</option><option value="hard">Hard · 50 min/day</option></select></label>
        <label>Exam date<input type="date" value={examDate} onChange={(event) => setExamDate(event.target.value)} style={{ ...input, marginTop: 6 }} /></label>
        <label>Creation method<select value={generationMode} onChange={(event) => setGenerationMode(event.target.value as any)} style={{ ...input, marginTop: 6 }}><option value="auto">Use AI when available</option><option value="deterministic">Built-in generator only</option><option value="ai">AI required</option></select></label>
      </div>
      <button disabled={busy || !canWrite || title.trim().length < 1 || notes.trim().length < 8} style={primary}><Sparkles size={16} /> Build complete study pack</button>
    </form>
  </Panel>;
}

function SetWorkspace({ set, plan, busy, act, close, canWrite }: { set: Item; plan: CompleteWorkspace['plan']; busy: boolean; act: (action: () => Promise<unknown>, options?: { reloadSelected?: string; clearSelected?: boolean }) => Promise<void>; close: () => void; canWrite: boolean }) {
  const [tab, setTab] = useState<'overview' | 'flashcards' | 'quiz' | 'review' | 'plan'>('overview');
  const {user}=useAuth();const {activeTenant}=useTenant();const studyTenant=activeTenant?.id??user?.currentTenantId;
  const refresh = { reloadSelected: set.id };
  const copy = (action: 'duplicate' | 'regenerate') => void act(() => moduleShellApi.studyforge.copyCompleteSet(set.id, action, { generationMode: 'auto', idempotencyKey: mutationKey(`studyforge-${action}`) }), action === 'regenerate' ? { clearSelected: true } : {});
  const remove = () => {
    if (window.confirm(`Delete “${set.title}” and its generated learning records?`)) void act(() => moduleShellApi.studyforge.deleteCompleteSet(set.id), { clearSelected: true });
  };
  return <Panel id="studyforge-set-workspace" eyebrow="Active set" title={set.title} description={`${set.course || 'General'} · ${set.difficulty} · ${set.generationProvenance?.effectiveMode === 'ai' ? 'AI-refined' : 'built-in creation'} · Quality check: ${set.qualityScore}/100`}>
    <header style={{...studyHero,marginBottom:12}} aria-label="Current learning material">
      <div style={{display:'flex',alignItems:'flex-start',flexWrap:'wrap',justifyContent:'space-between',gap:12,minWidth:0}}>
        <div style={{display:'flex',alignItems:'center',gap:12,minWidth:0}}><img src="/app-brand/studyforge-ai-mark.svg" alt="" width={40} height={40}/><div><div style={topLabel}>Current learning material</div><strong style={{display:'block',fontSize:'clamp(16px,2.5vw,22px)',lineHeight:1.3}}>{set.title}</strong></div></div>
        <button type="button" style={{...quiet,minHeight:44}} onClick={close}><ChevronLeft size={15}/> Library</button>
      </div>
      <p style={{margin:0,lineHeight:1.5,color:'#ddd6fe'}}>{set.status==='archived'?'Archived material is retained in your library.':'Pick your next study action; each opens the saved material or your native practice tools.'}</p>
      <nav aria-label="Study actions" style={actionGrid}>{([
        ['overview','Overview','Learn from the summary and key terms',FileText],
        ['flashcards','Flashcards',`Practice ${set.cards.length} saved flashcards`,BookMarked],
        ['quiz','Quiz',`Test ${set.questions.length} questions · ${set.attempts.length} saved attempts`,Brain],
        ['review','Review',`Recall ${set.shortAnswers.length} short answers and review sheet`,GraduationCap],
        ['plan','Plan',`Organize ${set.studyPlan.length} planned sessions`,CalendarClock],
      ] as const).map(([value,label,detail,Icon])=><button type="button" key={value} aria-label={value} aria-pressed={tab===value} aria-controls="studyforge-current-learning-action" style={{...actionButton,background:tab===value?'linear-gradient(140deg,#4b38af,#253b83)':'#10172de8',borderColor:tab===value?'#c4b5fd':'#605a83'}} onClick={()=>setTab(value)}><Icon size={21} aria-hidden="true" color="#ddd6fe"/><strong style={{fontSize:16}}>{label}</strong><span style={{fontSize:12,lineHeight:1.4,color:'#e0e7ff'}}>{detail}</span></button>)}</nav>
    </header>
    <div id="studyforge-current-learning-action" style={{ ...shellCard, marginBottom: 12, minWidth:0, overflowWrap:'anywhere' }}>
      {tab === 'overview' && <Overview set={set} />}
      {tab === 'flashcards' && studyTenant && user?.id && <StudyForgeFlashcardFocus key={set.id+':'+studyTenant+':'+user.id} setId={set.id} title={set.title} cards={set.cards} progress={set.progress??[]} tenantId={studyTenant} userId={user.id} canWrite={canWrite} disabled={busy} onCompleted={()=>void act(async()=>{},refresh)}/>}
      {tab === 'flashcards' && studyTenant && user?.id && <StudyForgeFlashcardReviewPlan key={set.id+':review:'+studyTenant+':'+user.id} tenantId={studyTenant} userId={user.id} setId={set.id} planId={set.planId} canWrite={canWrite} disabled={busy} onSaved={()=>void act(async()=>{},refresh)}/>}
      {tab === 'quiz' && studyTenant && user?.id && <Quiz set={set} busy={busy} act={act} canWrite={canWrite} tenantId={studyTenant} userId={user.id}/>}
      {tab === 'review' && studyTenant && user?.id && <StudyForgeRecallDesk key={set.id+':'+studyTenant+':'+user.id+':'+set.version} setId={set.id} version={set.version} tenantId={studyTenant} title={set.title} reviewSheet={set.reviewSheet} questions={set.shortAnswers} advancedExport={!!plan.limits.advancedExport}/>}
      {tab === 'plan' && studyTenant && user?.id && <StudyForgePlanWorkday key={set.id+':'+studyTenant+':'+user.id} setId={set.id} planId={set.planId} title={set.title} sessions={set.studyPlan} tenantId={studyTenant} userId={user.id} canWrite={canWrite} disabled={busy} onSaved={()=>void act(async()=>{},refresh)}/>}
    </div>
    <section aria-label="Study set tools" style={{...shellCard,display:'grid',gap:14,minWidth:0}}>
      <div><div style={topLabel}>Saved material</div><h3 style={{margin:'4px 0 8px'}}>Download a copy</h3><div style={{display:'flex',flexWrap:'wrap',gap:8}}>
        <a href={`/api/modules/studyforge-ai/study-sets/${set.id}/export?format=json`} style={{...quiet,textDecoration:'none',minHeight:44}}><Download size={15}/> JSON</a>
        {plan.limits.advancedExport&&<a href={`/api/modules/studyforge-ai/study-sets/${set.id}/export?format=csv`} style={{...quiet,textDecoration:'none',minHeight:44}}><Download size={15}/> CSV</a>}
      </div></div>
      <div style={{paddingTop:10,borderTop:'1px solid rgba(148,163,184,.25)'}}><div style={topLabel}>Library management</div><h3 style={{margin:'4px 0 8px'}}>Manage this study set</h3><p style={{color:semantic.textMuted,margin:'0 0 10px'}}>These actions manage the saved set, not your current quiz or practice session.</p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      <button disabled={busy || !canWrite} style={quiet} onClick={() => copy('duplicate')}><Copy size={15} /> Duplicate</button>
      <button disabled={busy || !canWrite} style={quiet} onClick={() => copy('regenerate')}><RefreshCw size={15} /> Regenerate revision</button>
      <button disabled={busy || !canWrite} style={quiet} onClick={() => void act(() => moduleShellApi.studyforge.updateCompleteSet(set.id, { status: set.status === 'active' ? 'archived' : 'active', expectedVersion: set.version }), refresh)}>{set.status === 'active' ? <Archive size={15} /> : <RotateCcw size={15} />}{set.status === 'active' ? ' Archive' : ' Restore'}</button>
      <button disabled={busy || !canWrite} style={{ ...quiet, color: '#fecaca', borderColor: 'rgba(248,113,113,.4)' }} onClick={remove}><Trash2 size={15} /> Delete</button>
      </div></div>
    </section>
  </Panel>;
}

function Overview({ set }: { set: Item }) {
  return <div style={{ display: 'grid', gap: 15 }}>
    <div><h3 style={{ margin: 0 }}>Summary</h3><p style={{ color: semantic.textMuted, lineHeight: 1.65 }}>{set.summary}</p></div>
    <div><h3>Key terms</h3><div style={grid}>{(set.keyTerms || []).map((term: Item, index: number) => <article key={`${term.term}-${index}`} style={{ background: '#090d1c', borderRadius: 10, padding: 12 }}><strong>{term.term}</strong><p style={{ color: semantic.textMuted }}>{term.definition}</p></article>)}</div></div>
    <div style={grid}><strong>{set.cards.length} flashcards</strong><strong>{set.questions.length} MCQs</strong><strong>{set.shortAnswers.length} short answers</strong><strong>{set.studyPlan.length} plan sessions</strong></div>
  </div>;
}

function Quiz({set,busy,act,canWrite,tenantId,userId}:{set:Item;busy:boolean;act:(action:()=>Promise<unknown>,options?:{reloadSelected?:string})=>Promise<void>;canWrite:boolean;tenantId:string;userId:string}) {
 return <div style={{display:'grid',gap:14,minWidth:0}}><StudyForgeQuizWorkbench key={tenantId+':'+userId+':'+set.id} setId={set.id} quizId={set.quizId} title={set.title} questions={set.questions} tenantId={tenantId} userId={userId} canWrite={canWrite} disabled={busy} onSaved={()=>{if(canWrite)void act(async()=>{},{reloadSelected:set.id});}}/>
 {!!set.attempts.length&&<div><h3>Attempt history</h3><p style={{color:semantic.textMuted}}>Open any saved attempt to review each selected answer against the recorded answer and source material.</p>{set.attempts.map((attempt:Item)=><div key={attempt.id}><AttemptReview attempt={attempt} questions={set.questions}/>{attempt.correctCount<attempt.totalCount&&<StudyForgeRemediationProgress tenantId={tenantId} setId={set.id} attemptId={attempt.id} disabled={busy}/>}</div>)}</div>}</div>;
}

function answerText(question: Item | undefined, index: unknown, fallback: string) {
  if (!question || !Array.isArray(question.choices) || !Number.isSafeInteger(index)) return fallback;
  const answer = question.choices[Number(index)];
  return typeof answer === 'string' && answer.trim() ? answer : fallback;
}

function savedText(value: unknown, fallback: string) {
  return typeof value === 'string' && value.trim() ? value : fallback;
}

function AttemptReview({ attempt, questions }: { attempt: Item; questions: Item[] }) {
  const review = Array.isArray(attempt.reviewJson) ? attempt.reviewJson : [];
  return <details data-testid="studyforge-attempt-review" style={{ ...shellCard, padding: 0, overflow: 'hidden', marginBottom: 9 }}>
    <summary style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: 13, cursor: 'pointer', fontWeight: 750 }}>
      <span>{new Date(attempt.completedAt).toLocaleString()}</span>
      <strong>{attempt.scorePercent}% · {attempt.correctCount}/{attempt.totalCount} correct</strong>
    </summary>
    <div style={{ borderTop: '1px solid rgba(148,163,184,.16)', padding: 13, display: 'grid', gap: 10 }}>
      {review.length === 0 ? <p style={{ color: semantic.textMuted }}>Answer-by-answer review was not recorded for this older attempt.</p> : review.map((item: Item, index: number) => {
        const question = questions.find((candidate) => candidate.id === item.questionId);
        const selected = answerText(question, item.selectedIndex, 'No selected answer was recorded.');
        const correct = answerText(question, item.correctIndex, 'The recorded correct answer is unavailable.');
        return <article key={`${attempt.id}-${item.questionId || index}`} style={{ background: '#090d1c', border: `1px solid ${item.correct ? 'rgba(52,211,153,.34)' : 'rgba(248,113,113,.34)'}`, borderRadius: 10, padding: 13 }}>
          <strong style={{ color: item.correct ? '#6ee7b7' : '#fca5a5' }}>{index + 1}. {savedText(question?.question, 'Saved question')}</strong>
          <p style={{ marginBottom: 5 }}><b>Selected answer:</b> {selected}</p>
          <p style={{ margin: '5px 0' }}><b>Correct answer:</b> {correct}</p>
          <p style={{ margin: '5px 0', color: semantic.textMuted }}><b>Explanation:</b> {savedText(item.explanation, 'No explanation was recorded.')}</p>
          <p style={{ margin: '5px 0 0', color: '#c4b5fd' }}><b>Source excerpt:</b> {savedText(item.sourceExcerpt, 'No source excerpt was recorded.')}</p>
        </article>;
      })}
    </div>
  </details>;
}

function Countdowns({ workspace, busy, act, canWrite,hrefFor,onChanged }: { workspace: CompleteWorkspace; busy: boolean; act: (action: () => Promise<unknown>) => Promise<void>; canWrite: boolean;hrefFor:(path:string)=>string;onChanged:(row:Item)=>void }) {
  const {user}=useAuth();const {activeTenant}=useTenant();const tenantId=activeTenant?.id??user?.currentTenantId;
  const [title, setTitle] = useState(''); const [examDate, setExamDate] = useState('');const [studySetId,setStudySetId]=useState('');
  const entitled = workspace.plan.limits.examCountdowns;
  return <Panel id="studyforge-exams" eyebrow="Exam planning" title="Countdowns that respect your time zone" description={entitled ? 'Save exam dates and see accurate day-by-day countdowns in your learning calendar.' : 'Exam countdowns are available on the OperatorOS Pro or Tutor StudyForge plan.'}>
    {entitled && <form onSubmit={(event) => { event.preventDefault(); void act(async () => { await moduleShellApi.studyforge.createCountdown({ title, examDate, timeZone: workspace.preferences.timeZone,studySetId:studySetId||null }); setTitle(''); setExamDate('');setStudySetId(''); }); }} style={{ ...shellCard, display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}><input aria-label="Exam title" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Certification exam" style={{ ...input, flex: '2 1 240px' }} /><input aria-label="Exam date" type="date" value={examDate} onChange={(event) => setExamDate(event.target.value)} style={{ ...input, flex: '1 1 180px' }} /><select aria-label="Study material for new exam" value={studySetId} onChange={e=>setStudySetId(e.target.value)} style={{...input,flex:'1 1 180px'}}><option value="">No linked study set</option>{workspace.sets.map(set=><option key={set.id} value={set.id}>{set.title}</option>)}</select><button disabled={busy || !canWrite || !title || !examDate} style={primary}><CalendarClock size={15} /> Add countdown</button></form>}
    {tenantId&&user?.id&&workspace.countdowns.length>0&&<StudyForgeExamWorkday tenantId={tenantId} userId={user.id} rows={workspace.countdowns} sets={workspace.sets} canWrite={canWrite&&entitled} disabled={busy} hrefFor={hrefFor} onChanged={onChanged}/>}
    <div style={grid}>{workspace.countdowns.length ? workspace.countdowns.map((countdown) => <article key={countdown.id} style={shellCard}><CalendarClock color="#a78bfa" /><strong style={{ display: 'block', margin: '10px 0 3px' }}>{countdown.title}</strong><span style={{ fontSize: 26 }}>{countdown.examDayState==='past'?'Date passed':countdown.examDayState==='today'?'Today':countdown.daysRemaining+' days'}</span><div style={{ color: semantic.textMuted, margin: '5px 0 12px' }}>{String(countdown.examDate).slice(0, 10)}</div><button disabled={busy || !canWrite} onClick={() => void act(() => moduleShellApi.studyforge.deleteCountdown(countdown.id))} style={quiet}><Trash2 size={14} /> Remove</button></article>) : <div style={shellCard}>No exam countdowns yet.</div>}</div>
  </Panel>;
}

function Account({ workspace }: { workspace: CompleteWorkspace }) {
  const generations = workspace.usage.generationCount || 0;
  const attempts = workspace.usage.quizAttemptCount || 0;
  const applicationStack = workspace.plan.source === 'application_stack';
  return <Panel id="studyforge-account" eyebrow="Application access" title="Access and usage" description={applicationStack ? 'StudyForge AI is fully unlocked for this organization through Application Stack. Subscription and team-access changes remain in OperatorOS.' : 'See this organization’s grandfathered StudyForge AI allowance and current monthly use. Account access remains managed in OperatorOS.'}>
    <div style={grid}><article style={shellCard}><strong style={{ fontSize: 22, textTransform: 'capitalize' }}>{applicationStack ? 'Application Stack' : `${workspace.plan.plan} plan`}</strong><p style={{ color: semantic.textMuted }}>{applicationStack ? 'Complete application access' : 'Grandfathered access managed in OperatorOS'}</p></article><article style={shellCard}><strong>{generations} / {workspace.plan.limits.generationsPerMonth ?? '∞'}</strong><p style={{ color: semantic.textMuted }}>Generations this month</p></article><article style={shellCard}><strong>{attempts} / {workspace.plan.limits.quizAttemptsPerMonth ?? '∞'}</strong><p style={{ color: semantic.textMuted }}>Quiz attempts this month</p></article><article style={shellCard}><strong>{workspace.plan.limits.flashcardsPerSet}</strong><p style={{ color: semantic.textMuted }}>Flashcards per set</p></article></div>
  </Panel>;
}
