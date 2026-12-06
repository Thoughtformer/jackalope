export function buildTimeline({ jobs = [], notes = [], races = [], query = '', agent = '', sinceMs = 0 } = {}) {
  const noteById = new Map(notes.map((n) => [n.id, n]));
  const entries = [];

  for (const job of jobs) {
    const note = noteById.get(job.noteId);
    const usage = (job.attempts ?? []).reduce(
      (acc, a) => ({
        in: acc.in + (Number(a.usage?.inputTokens) || 0),
        out: acc.out + (Number(a.usage?.outputTokens) || 0),
      }),
      { in: 0, out: 0 },
    );
    const ts = Date.parse(job.updatedAt || job.createdAt || '') || 0;
    entries.push({
      id: job.id,
      kind: 'job',
      timestamp: job.updatedAt || job.createdAt || new Date(0).toISOString(),
      timestampMs: ts,
      agent: job.providerId || 'unassigned',
      status: job.status || 'unknown',
      task: job.task || 'general',
      title: note?.text || job.prompt || `Job ${job.id}`,
      verified: job.status === 'verified' || job.verification?.passed === true,
      verifyOutput: job.verification?.output || '',
      tokensIn: usage.in,
      tokensOut: usage.out,
      output: job.output || '',
      diff: '',
    });
  }

  for (const race of races) {
    const ts = Date.parse(race.createdAt || '') || 0;
    const winner = race.contenders?.find((c) => c.id === race.winnerId);
    entries.push({
      id: race.id,
      kind: 'race',
      timestamp: race.createdAt || new Date(0).toISOString(),
      timestampMs: ts,
      agent: winner ? winner.providerId : (race.contenders ?? []).map((c) => c.providerId).join(', ') || 'compare',
      status: race.status || 'ready',
      task: 'compare',
      title: race.prompt || `Compare ${race.id}`,
      verified: Boolean(winner?.verify?.passed || (race.contenders ?? []).some((c) => c.verify?.passed)),
      verifyOutput: winner?.verify?.output || '',
      tokensIn: 0,
      tokensOut: 0,
      output: (race.contenders ?? []).map((c) => `${c.label}: ${c.status}${c.verify ? (c.verify.passed ? ' (VERIFY PASS)' : ' (VERIFY FAIL)') : ''}`).join('\n'),
      diff: winner?.diff || '',
    });
  }

  const needle = String(query ?? '').trim().toLowerCase();
  const agentFilter = String(agent ?? '').trim().toLowerCase();

  return entries
    .filter((entry) => {
      if (sinceMs > 0 && entry.timestampMs < sinceMs) return false;
      if (agentFilter && entry.agent.toLowerCase() !== agentFilter) return false;
      if (!needle) return true;
      const haystack = `${entry.title}\n${entry.agent}\n${entry.status}\n${entry.task}\n${entry.output}\n${entry.verifyOutput}\n${entry.diff}`.toLowerCase();
      return haystack.includes(needle);
    })
    .sort((a, b) => b.timestampMs - a.timestampMs);
}

export function summarizeTimeline(entries) {
  /** @type {Record<string, { agent: string, runs: number, verified: number, failed: number, tokensIn: number, tokensOut: number, passRate: number }>} */
  const byAgent = {};
  let totalRuns = 0;
  let totalVerified = 0;
  let totalTokensIn = 0;
  let totalTokensOut = 0;

  for (const entry of entries) {
    const key = entry.agent || 'unassigned';
    byAgent[key] ??= { agent: key, runs: 0, verified: 0, failed: 0, tokensIn: 0, tokensOut: 0, passRate: 0 };
    const bucket = byAgent[key];
    bucket.runs += 1;
    totalRuns += 1;
    if (entry.verified) {
      bucket.verified += 1;
      totalVerified += 1;
    } else if (entry.status === 'failed') {
      bucket.failed += 1;
    }
    bucket.tokensIn += entry.tokensIn || 0;
    bucket.tokensOut += entry.tokensOut || 0;
    totalTokensIn += entry.tokensIn || 0;
    totalTokensOut += entry.tokensOut || 0;
  }

  const agents = Object.values(byAgent)
    .map((bucket) => ({
      ...bucket,
      passRate: bucket.runs ? Math.round((bucket.verified / bucket.runs) * 100) : 0,
    }))
    .sort((a, b) => b.verified - a.verified || b.runs - a.runs);

  return {
    totalRuns,
    totalVerified,
    totalTokensIn,
    totalTokensOut,
    agents,
  };
}
