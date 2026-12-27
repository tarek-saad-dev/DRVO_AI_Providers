/**
 * Statistical aggregation helpers for DRVO AI Providers benchmarks.
 * Strictly separates successful latencies from errors and timeouts.
 */

export function percentile(sortedValues, p) {
  if (!sortedValues.length) return null;
  const idx = Math.ceil((p / 100) * sortedValues.length) - 1;
  return sortedValues[Math.max(0, Math.min(sortedValues.length - 1, idx))];
}

export function summarizeNumbers(values) {
  const clean = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!clean.length) {
    return { count: 0, min: null, median: null, avg: null, p95: null, max: null };
  }
  const sum = clean.reduce((acc, v) => acc + v, 0);
  const mid = Math.floor(clean.length / 2);
  const median =
    clean.length % 2 === 1 ? clean[mid] : Math.round((clean[mid - 1] + clean[mid]) / 2);

  return {
    count: clean.length,
    min: Math.round(clean[0]),
    median: Math.round(median),
    avg: Math.round(sum / clean.length),
    p95: Math.round(percentile(clean, 95)),
    max: Math.round(clean[clean.length - 1])
  };
}

export function estimateTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  // ~4 chars/token for English, ~2.5 chars/token for Arabic -> conservative hybrid estimate
  const arChars = (s.match(/[\u0600-\u06FF]/g) || []).length;
  const otherChars = s.length - arChars;
  return Math.max(1, Math.round(arChars / 2.5 + otherChars / 4));
}

export function aggregateRecords(records) {
  const byProvider = new Map();

  for (const r of records) {
    const key = r.provider;
    if (!byProvider.has(key)) byProvider.set(key, []);
    byProvider.get(key).push(r);
  }

  const providerSummaries = {};

  for (const [provider, list] of byProvider.entries()) {
    const total = list.length;
    const successes = list.filter((r) => r.ok);
    const timeouts = list.filter((r) => r.timedOut);
    const errors = list.filter((r) => !r.ok && !r.timedOut);

    const successLatencies = successes.map((r) => r.totalMs);
    const ttftValues = successes.map((r) => r.ttftMs).filter((v) => v != null);
    const tpsValues = successes.map((r) => r.tokensPerSec).filter((v) => v != null);
    const qualityScores = successes.map((r) => r.qualityScore).filter((v) => v != null);
    const continuationLatencies = successes
      .filter((r) => r.testId === 'multi_turn_t2')
      .map((r) => r.totalMs);

    const jsonTests = list.filter((r) => r.testId === 'structured_json');
    const jsonPassed = jsonTests.filter((r) => r.ok && r.passed).length;

    const toolTests = list.filter((r) => r.testId === 'tool_calling');
    const toolPassed = toolTests.filter((r) => r.ok && r.passed).length;

    const visionTests = list.filter((r) => r.testId === 'vision');
    const visionPassed = visionTests.filter((r) => r.ok && r.passed).length;

    const byTest = {};
    for (const r of list) {
      if (!byTest[r.testId]) byTest[r.testId] = [];
      byTest[r.testId].push(r);
    }

    const perTestStats = {};
    for (const [testId, tList] of Object.entries(byTest)) {
      const tOk = tList.filter((x) => x.ok);
      perTestStats[testId] = {
        runs: tList.length,
        successes: tOk.length,
        passed: tOk.filter((x) => x.passed).length,
        latencyMs: summarizeNumbers(tOk.map((x) => x.totalMs)),
        ttftMs: summarizeNumbers(tOk.map((x) => x.ttftMs).filter((v) => v != null)),
        avgQuality: tOk.length
          ? Math.round(tOk.reduce((a, b) => a + (b.qualityScore || 0), 0) / tOk.length)
          : 0,
        lastError: tList.find((x) => !x.ok)?.error || null
      };
    }

    providerSummaries[provider] = {
      provider,
      transport: successes[0]?.transport || list[0]?.transport || 'unknown',
      totalRuns: total,
      successCount: successes.length,
      errorCount: errors.length,
      timeoutCount: timeouts.length,
      successRatePct: total ? Number(((successes.length / total) * 100).toFixed(1)) : 0,
      errorRatePct: total ? Number(((errors.length / total) * 100).toFixed(1)) : 0,
      timeoutRatePct: total ? Number(((timeouts.length / total) * 100).toFixed(1)) : 0,
      latencySuccessMs: summarizeNumbers(successLatencies),
      ttftMs: summarizeNumbers(ttftValues),
      tokensPerSec: summarizeNumbers(tpsValues),
      continuationMs: summarizeNumbers(continuationLatencies),
      avgQualityScore: qualityScores.length
        ? Math.round(qualityScores.reduce((a, b) => a + b, 0) / qualityScores.length)
        : 0,
      jsonCompliancePct: jsonTests.length ? Math.round((jsonPassed / jsonTests.length) * 100) : null,
      toolCallAccuracyPct: toolTests.length ? Math.round((toolPassed / toolTests.length) * 100) : null,
      visionAccuracyPct: visionTests.length ? Math.round((visionPassed / visionTests.length) * 100) : null,
      costPerRequestUsd: 0, // All configured providers run on Free Tier or Web DOM
      perTest: perTestStats
    };
  }

  return providerSummaries;
}
