/**
 * Evidence: every check records what was expected, what was observed, by whom and
 * when. A scenario's outcome is derived from its checks, never asserted directly.
 */
export type Outcome = 'pass' | 'fail' | 'infra' | 'inconclusive';

export interface Check {
  oracle: string;
  requirement: string;
  what: string;
  expected: string;
  observed: string;
  pass: boolean;
  at: string;
  actors?: string[];
  screenshot?: string;
}

export interface Metric {
  name: string;
  value: number;
  unit: string;
}

export class Evidence {
  checks: Check[] = [];
  steps: { at: string; actor: string; action: string }[] = [];
  metrics: Metric[] = [];
  notes: string[] = [];

  step(actor: string, action: string) {
    this.steps.push({ at: new Date().toISOString(), actor, action });
  }
  check(c: Omit<Check, 'at'>): boolean {
    this.checks.push({ ...c, at: new Date().toISOString() });
    return c.pass;
  }
  metric(name: string, value: number, unit: string) {
    this.metrics.push({ name, value: Math.round(value * 10) / 10, unit });
  }
  get failed() {
    return this.checks.filter((c) => !c.pass);
  }
}

/** Infrastructure trouble (stack down, browser crash) is not an application defect. */
export class InfraError extends Error {}
