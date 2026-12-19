type DeadlineReviewSource = {
  id: string; kind: string; projectId: string; status: string; version: number; sourceReference: string | null;
};
type DeadlineReviewIntent = {
  due: string; expectedSha256: string; previousReviewId: string | null; decision: string; note: string;
  deadlines: DeadlineReviewSource[];
};
function records(value: unknown) { return value && typeof value === 'object' ? value as Record<string, unknown> : undefined; }

export function matchesDeadlineReviewReceipt(raw: unknown, expected: DeadlineReviewIntent): boolean {
  const receipt = records(records(raw)?.review);
  if (!receipt || typeof receipt.id !== 'string' || !receipt.id || receipt.id === expected.previousReviewId ||
      typeof receipt.reviewedAt !== 'string' || !Number.isFinite(Date.parse(receipt.reviewedAt)) ||
      receipt.due !== expected.due || receipt.sourceSha256 !== expected.expectedSha256 ||
      receipt.previousReviewId !== expected.previousReviewId || receipt.decision !== expected.decision ||
      receipt.note !== expected.note || !Array.isArray(receipt.deadlines) ||
      receipt.deadlines.length !== expected.deadlines.length) return false;
  const returned = new Map<string, Record<string, unknown>>();
  for (const item of receipt.deadlines) {
    const row = records(item);
    if (!row || typeof row.id !== 'string' || returned.has(row.id)) return false;
    returned.set(row.id, row);
  }
  return new Set(expected.deadlines.map(row => row.id)).size === expected.deadlines.length &&
    expected.deadlines.every(source => {
      const row = returned.get(source.id);
      return row?.kind === source.kind && row?.projectId === source.projectId &&
        row?.status === source.status && row?.version === source.version && row?.sourceReference === source.sourceReference;
    });
}
