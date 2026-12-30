type Choice = { id: string; label: string };
export type AdvisoryProof = { id: string; question: string; choices: readonly Choice[]; kind: 'open' | 'respond' | 'close' | 'cancel'; cancellationReason?: string };

function record(input: unknown): Record<string, unknown> | null {
  return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : null;
}

function matchesPoll(proof: AdvisoryProof, input: unknown) {
  const poll = record(input);
  if (!poll || poll.id !== proof.id || poll.question !== proof.question ||
    (poll.status !== 'open' && poll.status !== 'closed') || !Array.isArray(poll.choices) ||
    poll.choices.length !== proof.choices.length) return false;
  return proof.choices.every((expected, index) => {
    const received = record((poll.choices as unknown[])[index]);
    return received?.id === expected.id && received.label === expected.label;
  });
}

function matchesCancelled(proof:AdvisoryProof,poll:Record<string,unknown>|null){
 const result=record(poll?.result);return poll?.status==='closed'&&result?.suppressed===true&&result.counts===null&&result.cancelled===true&&result.cancellationReason===proof.cancellationReason;
}
export function matchesAdvisoryWrite(proof: AdvisoryProof, input: unknown) {
  const receipt = record(input);
  if (proof.kind === 'respond') return receipt?.pollId === proof.id && receipt.submitted === true;
  return matchesPoll(proof, receipt) && (proof.kind !== 'close' || receipt?.status === 'closed'&&record(receipt.result)?.cancelled!==true) && (proof.kind!=='cancel'||matchesCancelled(proof,receipt));
}

export function matchesAdvisoryRead(proof: AdvisoryProof, input: unknown) {
  const snapshot = record(input);
  const poll = record(snapshot?.poll);
  return matchesPoll(proof, poll) &&
    (proof.kind !== 'respond' || (snapshot?.submitted === true && snapshot.canVote === false)) &&
    (proof.kind !== 'close' || (poll?.status === 'closed' && snapshot?.canClose === false&&record(poll.result)?.cancelled!==true)) && (proof.kind!=='cancel'||(matchesCancelled(proof,poll)&&snapshot?.canClose===false&&snapshot?.canVote===false));
}
