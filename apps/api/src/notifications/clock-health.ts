/** The dispatch clock uses two existing authenticated LINE quota responses as its reference. */
export const CLOCK_REFERENCE_MAX_AGE_MS = 6 * 60_000;
const MAX_ROUND_TRIP_MS = 1000;
const MAX_OFFSET_MS = 3000;
const WALL_CLOCK_TOLERANCE_MS = 250;
const HTTP_DATE_UNCERTAINTY_MS = 1000;

export type ClockStatus = 'healthy' | 'degraded' | 'unavailable' | 'stale';

export interface ClockHealth {
  status: ClockStatus;
  checkedAt: Date | null;
  offsetMs: number | null;
  /** Conservative UTC bounds, populated only when the clock is safe for dispatch. */
  bounds: { earliest: Date; latest: Date } | null;
}

interface TimePoint {
  wall: number;
  monotonic: number;
}

export class DispatchClock {
  private samples = new Map<string, { min: number; max: number; received: TimePoint }>();
  private reference: { min: number; max: number; received: TimePoint } | null = null;
  private status: ClockStatus = 'unavailable';

  constructor(
    private readonly wall = Date.now,
    private readonly monotonic = () => performance.now(),
  ) {}

  capture(): TimePoint {
    return { wall: this.wall(), monotonic: this.monotonic() };
  }

  beginRefresh(): void {
    this.samples.clear();
  }

  observe(
    endpoint: string,
    date: string | null,
    age: string | null,
    start: TimePoint,
    end: TimePoint,
  ): void {
    const time = Date.parse(date ?? '');
    const elapsed = end.monotonic - start.monotonic;
    if (
      !Number.isFinite(time) ||
      new Date(time).toUTCString() !== date ||
      (age !== null && age !== '0') ||
      elapsed < 0 ||
      elapsed > MAX_ROUND_TRIP_MS ||
      Math.abs(end.wall - start.wall - elapsed) > WALL_CLOCK_TOLERANCE_MS
    )
      return;
    this.samples.set(endpoint, {
      min: time - end.wall - HTTP_DATE_UNCERTAINTY_MS,
      max: time - end.wall + HTTP_DATE_UNCERTAINTY_MS + elapsed,
      received: end,
    });
  }

  completeRefresh(ok: boolean): ClockHealth {
    const now = this.capture();
    const samples = [...this.samples.values()];
    this.samples.clear();
    if (!ok || samples.length !== 2 || samples.some((s) => this.wallChanged(s.received, now))) {
      this.status = 'unavailable';
      return this.health();
    }
    const min = Math.max(...samples.map((s) => s.min));
    const max = Math.min(...samples.map((s) => s.max));
    this.reference = min <= max ? { min, max, received: now } : null;
    this.status =
      this.reference && min >= -MAX_OFFSET_MS && max <= MAX_OFFSET_MS ? 'healthy' : 'degraded';
    return this.health();
  }

  private wallChanged(from: TimePoint, to: TimePoint): boolean {
    return (
      Math.abs(to.wall - from.wall - (to.monotonic - from.monotonic)) > WALL_CLOCK_TOLERANCE_MS
    );
  }

  health(): ClockHealth {
    const now = this.capture();
    const ref = this.reference;
    const age = ref ? now.monotonic - ref.received.monotonic : 0;
    if (ref && this.status === 'healthy') {
      if (age < 0 || this.wallChanged(ref.received, now)) this.status = 'degraded';
      else if (age >= CLOCK_REFERENCE_MAX_AGE_MS) this.status = 'stale';
    }
    return {
      status: this.status,
      checkedAt: ref ? new Date(ref.received.wall) : null,
      offsetMs: ref ? Math.round((ref.min + ref.max) / 2) : null,
      bounds:
        ref && this.status === 'healthy'
          ? {
              earliest: new Date(ref.received.wall + age + ref.min - WALL_CLOCK_TOLERANCE_MS),
              latest: new Date(ref.received.wall + age + ref.max + WALL_CLOCK_TOLERANCE_MS),
            }
          : null,
    };
  }
}
