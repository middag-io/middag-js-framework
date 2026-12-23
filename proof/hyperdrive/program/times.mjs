/**
 * The times: a hundred reads and a hundred writes, the median and the 95th percentile,
 * near the database and far from it.
 *
 * The median and not the average, because one request that waited for a new connection
 * moves an average of a hundred by several milliseconds and tells nobody which of the
 * hundred it was. The 95th percentile beside it is what says whether that happened.
 */

/** A measurement of nothing is refused: read as zero it would be the best result there is. */
function some(samples) {
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new Error("a time is measured over samples, and there are none");
  }
  for (const sample of samples) {
    if (typeof sample !== "number" || !Number.isFinite(sample) || sample < 0) {
      throw new Error(`${JSON.stringify(sample)} is not a time in milliseconds`);
    }
  }
  return [...samples].sort((one, other) => one - other);
}

/** The middle, and the mean of the two middle ones when there is an even count. */
export function median(samples) {
  const sorted = some(samples);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * The value below which that part of the samples fall, by the nearest-rank way: the
 * value of a sample that was really measured, and never one worked out between two of
 * them. A time that nothing took is not a time this proof reports.
 */
export function percentile(samples, which) {
  const sorted = some(samples);
  if (!Number.isFinite(which) || which <= 0 || which > 100) {
    throw new Error(`${JSON.stringify(which)} is not a percentile between 0 and 100`);
  }
  const rank = Math.ceil((which / 100) * sorted.length);
  return sorted[rank - 1];
}

/** What one measurement of the proof answers. */
export function measured(name, samples) {
  return {
    name,
    count: samples.length,
    median: median(samples),
    p95: percentile(samples, 95),
  };
}

/** One row of the table that goes into the `README.md`, in milliseconds. */
export function measuredSaid(one) {
  return `${one.name}: median ${Math.round(one.median)} ms, 95th ${Math.round(one.p95)} ms, over ${one.count}`;
}

/** Runs something a hundred times and keeps how long each one took. */
export async function timing(times, run, clock = () => performance.now()) {
  const samples = [];
  for (let at = 0; at < times; at += 1) {
    const started = clock();
    await run(at);
    samples.push(clock() - started);
  }
  return samples;
}
