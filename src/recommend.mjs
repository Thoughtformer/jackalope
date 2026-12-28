const BUILDING_KINDS = new Set(['implementation', 'fix', 'testing', 'scaffold', 'build']);
const DIRECTIONS = ['better', 'up', 'down'];
const BENCHMARK_AGENT_IDS = new Map([
  ['claude', 'claude-code'],
  ['agy', 'antigravity-cli'],
  ['antigravity', 'antigravity-cli'],
]);

function nameWords(name) {
  return name.toLowerCase().match(/[a-z0-9]+/g)?.join(' ') ?? '';
}

function matchModel(name, results) {
  if (typeof name !== 'string') return null;
  const label = name.trim();
  const words = nameWords(label);
  if (!words) return null;

  const matches = results.filter(({ model }) => label.includes('/')
    ? model.toLowerCase() === label.toLowerCase()
    : ` ${nameWords(model.split('/').at(-1))} `.includes(` ${words} `));
  return matches.length === 1 ? matches[0] : null;
}

function evidence({ model, score, margin, costUsd, secondsPerTask, effort, date, url }) {
  return { model, score, margin, costUsd, secondsPerTask, effort, date, url };
}

function hasComparableScores(result) {
  return result && Number.isFinite(result.score) && Number.isFinite(result.margin) && Number.isFinite(result.costUsd);
}

function directionFor(current, proposed, demanding) {
  if (proposed.score - proposed.margin > current.score + current.margin) {
    if (proposed.costUsd <= current.costUsd) return 'better';
    if (demanding) return 'up';
  }
  if (!demanding && proposed.costUsd < current.costUsd
      && current.score - current.margin <= proposed.score + proposed.margin) return 'down';
  return null;
}

export function recommendModel({ enabled = true, agent, current, available = [], taskKind, demanding = false, declined = [] }, scores) {
  if (!enabled || !BUILDING_KINDS.has(taskKind) || !agent) return null;
  const benchmarkAgent = BENCHMARK_AGENT_IDS.get(agent) ?? agent;
  const results = scores.results.filter((result) => result.agent === benchmarkAgent);
  const running = matchModel(current, results);
  if (!hasComparableScores(running)) return null;

  const candidates = [];
  for (const model of available) {
    const proposed = matchModel(model, results);
    const key = `${taskKind}:${model}`;
    if (!hasComparableScores(proposed) || proposed === running || declined.includes(key)) continue;
    const direction = directionFor(running, proposed, demanding);
    if (direction) candidates.push({ direction, model, proposed, key });
  }
  candidates.sort((a, b) => DIRECTIONS.indexOf(a.direction) - DIRECTIONS.indexOf(b.direction)
    || (a.direction === 'down' ? a.proposed.costUsd - b.proposed.costUsd : b.proposed.score - a.proposed.score));

  const choice = candidates[0];
  if (!choice) return null;
  const proposed = evidence(choice.proposed);
  const describe = (name, result) => `${name} scored ${result.score} ± ${result.margin} at ${result.effort ?? 'unspecified'} effort with an API cost of $${result.costUsd.toFixed(2)}`;
  return { ...choice, current: evidence(running), proposed,
    reason: `In the benchmark, ${describe(current, running)}, while ${describe(choice.model, proposed)}.` };
}
