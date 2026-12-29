import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

function section(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.notEqual(from, -1, `missing ${start}`);
  assert.notEqual(to, -1, `missing ${end}`);
  return source.slice(from, to);
}

test('StudyForge derives tenant viewer capability and threads it through both workspaces', () => {
  const routeShell = read('apps/web/src/components/module-shells/StudyForgeRouteShell.tsx');
  const shell = read('apps/web/src/components/module-shells/StudyForgeShell.tsx');
  const complete = read('apps/web/src/components/module-shells/StudyForgeCompleteWorkspace.tsx');

  assert.match(routeShell, /useModuleAccessLevel/);
  assert.match(routeShell.replace(/\s+/g, ''), /moduleAccessLevel==='user'\|\|moduleAccessLevel==='manager'/);
  assert.match(routeShell, /canWrite=\{canWriteModule\}/);
  assert.match(shell, /canWrite = true/);
  assert.match(shell, /StudyForgeCompleteWorkspace[\s\S]{0,180}canWrite=\{canWrite\}/);
  assert.ok((shell.match(/canWrite=\{canWrite\}/g) ?? []).length >= 7);
  assert.match(complete, /canWrite = true/);
  assert.ok((complete.match(/canWrite=\{canWrite\}/g) ?? []).length >= 7);
});

test('legacy persisted learning activity requires module write access', () => {
  const routes = read('apps/api/src/routes/studyforge-routes.ts');
  assert.match(routes, /quizzes\/:id\/attempts', \{ preHandler: writeGuards \}/);
  assert.match(routes, /cards\/:id\/reviews', \{ preHandler: writeGuards \}/);
  assert.match(routes, /plan-sessions\/:id', \{ preHandler: writeGuards \}/);
});

test('StudyForge viewers receive a clear notice and legacy mutation controls stay inert', () => {
  const source = read('apps/web/src/components/module-shells/StudyForgeShell.tsx');
  const mutate = section(source, 'const mutate = async', 'const navigate =');

  assert.match(source, /data-testid="studyforge-read-only"/);
  assert.match(source, /data-can-write=\{canWrite \? 'true' : 'false'\}/);
  assert.match(mutate, /if \(!canWrite\)/);
  assert.match(mutate, /READ_ONLY_MESSAGE/);
  assert.match(source, /button-studyforge-subject-create" disabled=\{busy \|\| !canWrite\}/);
  assert.match(source, /button-studyforge-source-create" disabled=\{busy \|\| !canWrite/);
  assert.match(source, /input disabled=\{!canWrite\} type="file"/);
  assert.match(source, /button-studyforge-generation-create" disabled=\{busy \|\| !canWrite/);
  assert.match(source, /function lifecycle[\s\S]{0,500}<button disabled=\{!canWrite\}/);
  assert.match(source, /Edit card<\/button>/);
  assert.match(source, /Edit question<\/button>/);
  assert.match(source, /Edit session<\/button>/);
  assert.ok((source.match(/disabled=\{busy \|\| !canWrite/g) ?? []).length >= 8);
  assert.match(source, /button-studyforge-quiz-submit-[\s\S]{0,100}disabled=\{busy \|\| !canWrite/);
  const cards = section(source, 'function CardEditor', 'function Quizzes');
  assert.match(cards, /disabled=\{busy \|\| !canWrite\}/);
  assert.match(cards, /moduleShellApi\.studyforge\.reviewCard/);

  // Refresh, navigation, local answer selection, and authorized exports remain read operations.
  assert.match(source, /onClick=\{\(\) => void load\(\)\} disabled=\{busy\}/);
  assert.match(source, /onClick=\{\(\) => navigate\(id\)\}/);
  assert.match(source, /type="radio" name=\{question\.id\}[\s\S]{0,180}setAnswers/);
  assert.match(source, /href="\/api\/modules\/studyforge-ai\/export\?format=json"/);
  assert.match(source, /href="\/api\/modules\/studyforge-ai\/export\?format=csv"/);
});

test('complete-set viewers can study locally but cannot persist set, session, quiz, plan, or countdown changes', () => {
  const source = read('apps/web/src/components/module-shells/StudyForgeCompleteWorkspace.tsx');
  const focus = read('apps/web/src/components/module-shells/StudyForgeFlashcardFocus.tsx');
  const quiz = read('apps/web/src/components/module-shells/StudyForgeQuizWorkbench.tsx');
  const plan = read('apps/web/src/components/module-shells/StudyForgePlanWorkday.tsx');
  const planner = read('apps/web/src/components/module-shells/StudyForgePlanPlanner.tsx');
  const recall = read('apps/web/src/components/module-shells/StudyForgeRecallDesk.tsx');
  const exam = read('apps/web/src/components/module-shells/StudyForgeExamWorkday.tsx');
  const folders = read('apps/web/src/components/module-shells/StudyForgeFolderWorkbench.tsx');
  const act = section(source, 'const act = async', 'const open = async');
  const rate = section(focus, 'function rate(', 'function finish(');
  const operateQuiz = section(quiz, 'function operate(', 'useEffect(()=>');
  const operatePlan = section(plan, 'function operate(', 'const planned=');

  assert.match(source, /data-testid="studyforge-complete-read-only"/);
  assert.match(source, /data-can-write=\{canWrite \? 'true' : 'false'\}/);
  assert.match(act, /if \(!canWrite\)/);
  assert.match(act, /READ_ONLY_MESSAGE/);
  // The old inline workspace was split into dedicated native workbenches; pin each mount and its mutation boundary.
  for (const component of ['StudyForgeFlashcardFocus','StudyForgeQuizWorkbench','StudyForgePlanWorkday','StudyForgeFolderWorkbench']) {
    assert.match(source, new RegExp('<'+component+'[^>]*canWrite=\\{canWrite\\}'));
  }
  assert.match(source, /<StudyForgeExamWorkday[^>]*canWrite=\{canWrite&&entitled\}/);
  assert.match(rate, /!loaded\|\|!canWrite\|\|locked\|\|!card/);
  assert.match(focus, /function proceed\(value:Saved\)\{if\(!canWrite\|\|active\.current\)return/);
  assert.match(focus, /function finish\(\)\{if\(!saved\?\.sessionId\|\|!snapshot\|\|!canWrite\|\|locked\)return/);
  assert.match(focus, /e\.key==='1'\)rate\('learning'\)/);
  assert.match(focus, /e\.key==='2'\)rate\('known'\)/);
  assert.match(focus, /disabled=\{locked\|\|!canWrite\|\|!loaded\} onClick=\{\(\)=>rate\('learning'\)\}/);
  assert.match(focus, /disabled=\{locked\|\|!canWrite\|\|!loaded\} onClick=\{\(\)=>rate\('known'\)\}/);
  assert.match(focus, /if\(canWrite\)prior=parseSaved/);
  assert.match(operateQuiz, /write&&!canWrite\)return/);
  assert.match(operateQuiz, /if\(!confirmed&&write\)\{const response=await fetch/);
  assert.match(quiz, /if\(canWrite&&raw&&keyOk/);
  const submitQuiz=quiz.split('\n').find(line=>line.includes('Submit and review</button>'))??'';
  assert.match(submitQuiz, /disabled=\{locked\|\|!canWrite\|\|!loaded\|\|!questions\.length\|\|!questions\.every/);
  assert.match(submitQuiz, /onClick=\{\(\)=>operate\(\{idempotencyKey:[\s\S]*?\},true\)\}/);
  assert.match(operatePlan, /disabled\|\|!canWrite&&write\)return/);
  assert.match(operatePlan, /if\(!write\)\{setError[\s\S]*?return;\}/);
  assert.match(plan, /\{canWrite&&!pending&&<>/);
  assert.match(plan, /\{canWrite&&<StudyForgePlanPlanner[^>]*canWrite=\{canWrite\}/);
  assert.match(plan, /if\(canWrite&&saved&&typeof saved\.id/);
  assert.match(planner, /\(!canWrite&&write\)\)return/);
  assert.match(planner, /if\(!canWrite\|\|mode==='edit'&&!row\)return/);
  assert.match(folders, /\(!verify&&!canWrite\)\)return/);
  assert.match(folders, /const locked=busy\|\|disabled\|\|!!pending\|\|!canWrite/);
  assert.match(folders, /function submit\(\)\{if\(locked\|\|stale\|\|invalid/);
  assert.match(exam, /function save\(\)\{if\(!row\|\|!draft\|\|!canWrite\|\|uncertain\)return/);
  assert.match(exam, /disabled=\{!canWrite\|\|busy\|\|disabled\|\|uncertain\}>Save exam planning revision/);
  // Nine still-inline save controls plus all extracted guards above replace the old ten-inline assertion.
  assert.ok((source.match(/disabled=\{busy \|\| !canWrite/g) ?? []).length >= 9);
  const countdowns = section(source, 'function Countdowns', 'function Account');
  assert.match(countdowns, /moduleShellApi\.studyforge\.createCountdown/);
  assert.match(countdowns, /moduleShellApi\.studyforge\.deleteCountdown/);
  assert.ok((countdowns.match(/disabled=\{busy \|\| !canWrite/g) ?? []).length >= 2);

  // Opening saved sets, revealing and browsing cards, choosing draft quiz answers,
  // reading review material and downloading allowed exports remain available to viewers.
  assert.match(source, /onClick=\{\(\) => void open\(set\.id\)\} disabled=\{busy\}/);
  assert.match(focus, /onClick=\{\(\)=>setFlipped\(x=>!x\)\} disabled=\{locked\}/);
  assert.match(focus, /aria-label="Previous card" onClick=\{\(\)=>\{setIndex\(i=>Math\.max/);
  assert.match(focus, /aria-label="Next card" onClick=\{\(\)=>\{setIndex\(i=>Math\.min/);
  assert.match(quiz, /type="radio" name=\{q\.id\}[\s\S]{0,160}onChange=\{\(\)=>setAnswers/);
  assert.match(source, /<StudyForgeRecallDesk[^>]*reviewSheet=\{set\.reviewSheet\} questions=\{set\.shortAnswers\}/);
  assert.match(recall, /Reveal saved answer for comparison/);
  assert.match(recall, /Download questions-only worksheet/);
  assert.match(recall, /if\(active\.current\|\|!advancedExport\|\|getActiveTenantId\(\)!==tenantId\)return/);
  assert.match(source, /export\?format=json/);
  assert.match(source, /export\?format=csv/);
});
