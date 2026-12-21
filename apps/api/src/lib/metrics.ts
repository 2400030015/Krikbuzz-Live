import { monitorEventLoopDelay } from 'node:perf_hooks';

/**
 * Minimal in-process metrics registry rendered in the Prometheus text format (plan §9.7,
 * P5-T12). No dependency: counters, gauges read on demand, and fixed-bucket histograms.
 */

export class Histogram {
  readonly counts: number[];
  sum = 0;
  count = 0;
  max = 0;

  constructor(
    readonly name: string,
    readonly help: string,
    readonly buckets: readonly number[],
  ) {
    this.counts = buckets.map(() => 0);
  }

  observe(v: number): void {
    this.sum += v;
    this.count++;
    if (v > this.max) this.max = v;
    this.buckets.forEach((b, i) => {
      if (v <= b) this.counts[i] = (this.counts[i] ?? 0) + 1;
    });
  }

  render(): string {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`];
    this.buckets.forEach((b, i) => {
      lines.push(`${this.name}_bucket{le="${String(b)}"} ${String(this.counts[i] ?? 0)}`);
    });
    lines.push(`${this.name}_bucket{le="+Inf"} ${String(this.count)}`);
    lines.push(`${this.name}_sum ${String(this.sum)}`, `${this.name}_count ${String(this.count)}`);
    return lines.join('\n');
  }
}

export class Metrics {
  private readonly counters = new Map<string, { help: string; value: number }>();
  private readonly gauges = new Map<string, { help: string; read: () => number }>();
  readonly commitToBroadcastMs = new Histogram(
    'krikbuzz_commit_to_broadcast_ms',
    'Ball commit acknowledgement to local hub broadcast, milliseconds',
    [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500],
  );

  constructor() {
    // Event-loop delay separates "the process stalled" from "the database stalled".
    const loop = monitorEventLoopDelay({ resolution: 20 });
    loop.enable();
    this.gauge('krikbuzz_event_loop_delay_max_ms', 'Max event-loop delay since start, ms', () =>
      Math.round(loop.max / 1e6),
    );
    this.gauge('krikbuzz_event_loop_delay_p99_ms', 'p99 event-loop delay since start, ms', () =>
      Math.round(loop.percentile(99) / 1e6),
    );
  }

  inc(name: string, help: string, by = 1): void {
    const c = this.counters.get(name);
    if (c === undefined) this.counters.set(name, { help, value: by });
    else c.value += by;
  }

  counter(name: string): number {
    return this.counters.get(name)?.value ?? 0;
  }

  gauge(name: string, help: string, read: () => number): void {
    this.gauges.set(name, { help, read });
  }

  render(): string {
    const out: string[] = [];
    for (const [name, c] of this.counters) {
      out.push(`# HELP ${name} ${c.help}`, `# TYPE ${name} counter`, `${name} ${String(c.value)}`);
    }
    for (const [name, g] of this.gauges) {
      out.push(`# HELP ${name} ${g.help}`, `# TYPE ${name} gauge`, `${name} ${String(g.read())}`);
    }
    out.push(this.commitToBroadcastMs.render());
    return `${out.join('\n')}\n`;
  }
}
