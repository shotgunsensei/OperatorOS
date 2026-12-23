import unittest
from replit_attempt_window import evaluate


class ReplitAttemptWindow(unittest.TestCase):
    def setUp(self):
        self.decision = '2026-12-22T21:30:00Z'
        self.history = {'complete': True, 'coversFrom': '2026-12-22T05:00:00Z',
                        'coversThrough': self.decision, 'attempts': []}

    def test_complete_authoritative_window_only_clears_attempt_evidence(self):
        out = evaluate(self.decision, self.history, self.history)
        self.assertTrue(out['attemptWindowClear'])
        self.assertFalse(out['authorizesPublish'])
        self.assertEqual(out['easternDate'], '2026-12-22')

    def test_latest_status_is_not_full_history(self):
        out = evaluate(self.decision, {'status': 'success', 'deploymentId': 'fixture'}, self.history)
        self.assertIn('provider-history-incomplete', out['blockers'])

    def test_unknown_or_failed_attempt_spends_slot_even_if_manual(self):
        for status in ('failed', 'unknown', 'pending', 'success'):
            entry = {'startedAt': '2026-12-22T05:00:00Z', 'status': status}
            out = evaluate(self.decision, self.history, {**self.history, 'attempts': [entry]})
            self.assertIn('durable-ledger-attempt-exists', out['blockers'])

    def test_pending_before_midnight_still_blocks(self):
        old = {'startedAt': '2026-12-22T04:59:59Z', 'status': 'pending'}
        out = evaluate(self.decision, {**self.history, 'attempts': [old]}, self.history)
        self.assertIn('provider-history-unresolved-attempt', out['blockers'])

    def test_neither_utc_midnight_nor_stale_coverage_qualify(self):
        self.assertFalse(evaluate('2026-12-23T00:00:00Z', self.history, self.history)['attemptWindowClear'])
        stale = {**self.history, 'coversThrough': '2026-12-22T21:29:59Z'}
        self.assertIn('durable-ledger-window-unverified', evaluate(self.decision, self.history, stale)['blockers'])

    def test_daylight_saving_uses_eastern_midnight(self):
        decision = '2026-03-08T20:30:00Z'
        full = {**self.history, 'coversFrom': '2026-03-08T05:00:00Z', 'coversThrough': decision}
        self.assertTrue(evaluate(decision, full, full)['attemptWindowClear'])
        late = {**full, 'coversFrom': '2026-03-08T05:00:01Z'}
        self.assertFalse(evaluate(decision, late, full)['attemptWindowClear'])


if __name__ == '__main__':
    unittest.main()
