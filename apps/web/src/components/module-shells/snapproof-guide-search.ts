type GuideSearchFields = { name?: unknown; description?: unknown; defaultJobType?: unknown; sections?: unknown };
const text = (value: unknown) => typeof value === 'string' ? value : '';

export function matchesSnapProofGuide(guide: GuideSearchFields, query: string): boolean {
  const normalize = (value: string) => value.toLowerCase().replaceAll('_',' ').trim();
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const sections = Array.isArray(guide.sections) ? guide.sections.flatMap(step =>
    step && typeof step === 'object' ? [text(step.label), text(step.guidance)] : []) : [];
  const source = normalize([text(guide.name), text(guide.description), text(guide.defaultJobType), ...sections].join(' '));
  return terms.every(term => source.includes(term));
}
