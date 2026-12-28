import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyReleaseQualification, runReleaseQualificationRoute } from './release-qualification-route.mjs';

const pr = (head, base, draft) => ({ pull_request: { draft, head: { ref: head }, base: { ref: base } } });
const full = (event, payload, ref = '') => assert.equal(classifyReleaseQualification(event, payload, ref).route, 'full');

test('independent draft topic proposals defer exact broad qualification', () => {
  assert.equal(classifyReleaseQualification('pull_request', pr('feat/food-work', 'integration/cumulative', true)).route, 'deferred');
  assert.equal(classifyReleaseQualification('pull_request', pr('fix/callcommand', 'fix/prior-work', true)).route, 'deferred');
});

test('every integrated or staged release draft still runs all required gates', () => {
  full('pull_request', pr('integration/current', 'integration/prior', true));
  full('pull_request', pr('stage/release', 'fix/prior', true));
});

test('all PRs targeting main and every non-draft PR run the full gate', () => {
  full('pull_request', pr('feat/topic', 'main', true));
  full('pull_request', pr('feat/topic', 'integration/current', false));
});

test('main push and deliberate workflow dispatch still run the full gate', () => {
  full('push', {}, 'refs/heads/main');
  full('workflow_dispatch', {}, 'refs/heads/integration/current');
});

test('unknown or incomplete source metadata fails closed rather than qualifying', () => {
  for (const [event, payload, ref] of [['push', {}, 'refs/heads/feature'], ['pull_request', {}, ''], ['pull_request', pr('feat/x', '', true), ''], ['pull_request', pr('feat/x', 'main', 'true'), ''], ['unknown', {}, '']]) {
    assert.equal(classifyReleaseQualification(event, payload, ref).route, 'invalid');
  }
});

test('a deferred draft emits an explicit nonzero gate result, never a green skip', () => {
  const messages = [];
  const result = runReleaseQualificationRoute({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: '/fixture/event.json' }, {
    readEvent: () => pr('feat/topic', 'integration/current', true), log: message => messages.push(message),
  });
  assert.equal(result, 1);
  assert.match(messages.join('\n'), /not qualified/i);
});

test('full qualification selection is not itself release proof', () => {
  const messages = [];
  const result = runReleaseQualificationRoute({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: '/fixture/event.json' }, {
    readEvent: () => pr('integration/release', 'integration/current', true), log: message => messages.push(message),
  });
  assert.equal(result, 0);
  assert.match(messages.join('\n'), /full gate required/i);
});
