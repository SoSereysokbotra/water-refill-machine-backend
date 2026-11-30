/**
 * Small circuit breaker for the ABA PayWay adapter (Plan B4.5: 5 failures / 30 s -> open 30 s).
 *
 * closed    -> calls pass; failures inside the window are counted
 * open      -> calls are refused at once (no 8 s timeouts piling up while ABA is down)
 * half-open -> after openMs ONE trial call is let through: success closes, failure opens again
 *
 * Only "ABA unavailable" outcomes count as failures (network, timeout, ABA 8/11/429); a business rejection
 * proves ABA is reachable and counts as success. One breaker per process (each api/worker decides alone).
 */
export type CircuitState = 'closed' | 'open' | 'half-open';

export interface CircuitBreakerOptions {
  failureThreshold: number;
  windowMs: number;
  openMs: number;
  now?: () => number;
  onStateChange?: (state: CircuitState) => void;
}

export class CircuitBreaker {
  private state: CircuitState = 'closed';
  private failures: number[] = [];
  private openedAt = 0;
  private trialInFlight = false;
  private readonly now: () => number;

  constructor(private readonly opts: CircuitBreakerOptions) {
    this.now = opts.now ?? Date.now;
  }

  get currentState(): CircuitState {
    if (this.state === 'open' && this.now() - this.openedAt >= this.opts.openMs) return 'half-open';
    return this.state;
  }

  /** true = the call may go to ABA. In half-open only one trial call at a time is allowed. */
  tryAcquire(): boolean {
    const state = this.currentState;
    if (state === 'closed') return true;
    if (state === 'open') return false;
    if (this.trialInFlight) return false;
    this.trialInFlight = true;
    this.setState('half-open');
    return true;
  }

  onSuccess(): void {
    this.trialInFlight = false;
    this.failures = [];
    if (this.state !== 'closed') this.setState('closed');
  }

  onFailure(): void {
    const now = this.now();
    if (this.state === 'half-open') {
      this.trialInFlight = false;
      this.open(now);
      return;
    }
    this.failures = this.failures.filter((t) => now - t < this.opts.windowMs);
    this.failures.push(now);
    if (this.failures.length >= this.opts.failureThreshold) this.open(now);
  }

  private open(now: number): void {
    this.openedAt = now;
    this.failures = [];
    this.setState('open');
  }

  private setState(state: CircuitState): void {
    if (this.state === state) return;
    this.state = state;
    this.opts.onStateChange?.(state);
  }
}
