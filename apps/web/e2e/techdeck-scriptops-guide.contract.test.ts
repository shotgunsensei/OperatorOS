import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Guide, { isScriptOpsRunbookDetail } from '../src/components/module-shells/TechDeckScriptOpsGuide.js';

const runbook = { id: 'exact-tenant-scoped-record', pageType: 'runbook', tags: ['ninjamation', 'imported-reference'] };

test('only an exact imported runbook detail, not a list, another record or a manual draft, gets the guide', () => {
  assert.equal(isScriptOpsRunbookDetail('runbooks', runbook.id, runbook), true);
  assert.equal(isScriptOpsRunbookDetail('runbooks', undefined, runbook), false);
  assert.equal(isScriptOpsRunbookDetail('runbooks', runbook.id, null), false);
  assert.equal(isScriptOpsRunbookDetail('documentation', runbook.id, runbook), false);
  assert.equal(isScriptOpsRunbookDetail('runbooks', 'other-record', runbook), false);
  assert.equal(isScriptOpsRunbookDetail('runbooks', runbook.id, { ...runbook, tags: ['ninjamation'] }), false);
  assert.equal(isScriptOpsRunbookDetail('runbooks', runbook.id, { ...runbook, pageType: 'documentation' }), false);
});

test('starts as a native keyboard-operable disclosure without loading tutorial content, images or links', () => {
  const html = renderToStaticMarkup(createElement(Guide));
  assert.match(html, /^<details [^>]+><summary /);
  assert.match(html, /How to check this Script Ops handoff/);
  assert.doesNotMatch(html, /^<details[^>]*\sopen(?:=|>|\s)|techdeck-scriptops-guide-steps|<img|<video|<iframe|href=|src=/u);
});
