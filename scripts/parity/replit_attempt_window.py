"""Read-only consistency check for explicitly verified Replit attempt evidence.

This script cannot verify the provenance or completeness of supplied records.
A clear result does not establish staged identity, safe DB, rollback or signed
acceptance and never authorizes a publish.
"""
import argparse
import json
import re
from datetime import date, datetime, time, timezone
from pathlib import Path
from zoneinfo import ZoneInfo


EASTERN = ZoneInfo('America/New_York')
RESOLVED = {'success', 'failed', 'cancelled'}


def parse_instant(value):
    if not isinstance(value, str) or not re.fullmatch(
            r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})', value):
        raise ValueError('Use an exact timezone-qualified timestamp')
    return datetime.fromisoformat(value.replace('Z', '+00:00')).astimezone(timezone.utc)


def evidence_blockers(label, evidence, midnight, decision):
    if not isinstance(evidence, dict) or evidence.get('complete') is not True:
        return [label + '-incomplete']
    try:
        start = parse_instant(evidence.get('coversFrom'))
        end = parse_instant(evidence.get('coversThrough'))
    except ValueError:
        return [label + '-window-unverified']
    if not start <= midnight <= decision <= end:
        return [label + '-window-unverified']
    attempts = evidence.get('attempts')
    if not isinstance(attempts, list):
        return [label + '-attempts-unverified']
    blockers = set()
    for attempt in attempts:
        try:
            started = parse_instant(attempt.get('startedAt'))
            status = attempt.get('status')
            if not isinstance(status, str) or started > end:
                raise ValueError('Incomplete attempt')
        except (AttributeError, ValueError):
            blockers.add(label + '-attempts-unverified')
            continue
        if midnight <= started:
            blockers.add(label + '-attempt-exists')
        elif status not in RESOLVED:
            blockers.add(label + '-unresolved-attempt')
    return sorted(blockers)


def evaluate(decision_at, provider_history, durable_ledger):
    decision = parse_instant(decision_at)
    eastern = decision.astimezone(EASTERN)
    eastern_date: date = eastern.date()
    midnight = datetime.combine(eastern_date, time(), EASTERN).astimezone(timezone.utc)
    blockers = []
    if (eastern.hour, eastern.minute) != (16, 30):
        blockers.append('outside-eastern-publish-decision')
    blockers += evidence_blockers('provider-history', provider_history, midnight, decision)
    blockers += evidence_blockers('durable-ledger', durable_ledger, midnight, decision)
    return {'easternDate': eastern_date.isoformat(), 'attemptWindowClear': not blockers,
            'blockers': blockers, 'authorizesPublish': False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--decision-at', required=True, help='Timestamp of the decision, in the 4:30 p.m. Eastern minute')
    parser.add_argument('provider_history', type=Path)
    parser.add_argument('durable_ledger', type=Path)
    args = parser.parse_args()
    try:
        result = evaluate(args.decision_at, json.loads(args.provider_history.read_text()),
                          json.loads(args.durable_ledger.read_text()))
    except (OSError, ValueError):
        result = {'attemptWindowClear': False, 'blockers': ['invalid-evidence-or-decision'], 'authorizesPublish': False}
    print(json.dumps(result))
    return 0 if result['attemptWindowClear'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
