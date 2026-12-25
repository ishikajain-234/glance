import { app } from 'electron';
import type { ResourceSummary } from '../shared/types';

export interface ProcessMetricLike {
  pid: number;
  memory: { workingSetSize: number }; // Electron reports workingSetSize in KiB
}

export interface SleepCandidate {
  id: string;
  isActive: boolean;
  isAgent: boolean;
  isAudible: boolean;
  isSleeping: boolean;
  lastActiveAt: number;
  pid: number | null;
}

/**
 * Pure helper: summarizes total RAM across Electron processes and maps each active tab PID to MB.
 */
export function computeMemoryStats(
  metrics: ProcessMetricLike[],
  savedBySleepingTabsMb: number,
  sleepingCount: number,
  sleepMinutes: number
): { summary: ResourceSummary; ramByPidMb: Map<number, number> } {
  let totalKb = 0;
  const ramByPidMb = new Map<number, number>();

  for (const m of metrics) {
    const kb = m.memory?.workingSetSize ?? 0;
    totalKb += kb;
    ramByPidMb.set(m.pid, Math.round(kb / 1024));
  }

  return {
    summary: {
      totalRamMb: Math.round(totalKb / 1024),
      savedRamMb: Math.round(savedBySleepingTabsMb),
      sleepingCount,
      sleepMinutes,
    },
    ramByPidMb,
  };
}

/**
 * Pure helper: returns IDs of idle tabs eligible to sleep.
 * Never sleeps the active tab, agent tabs, audible tabs, or tabs already sleeping.
 */
export function pickTabsToSleep(
  tabs: SleepCandidate[],
  nowMs: number,
  sleepMinutes: number
): string[] {
  if (sleepMinutes <= 0) return [];
  const thresholdMs = sleepMinutes * 60_000;
  const due: string[] = [];

  for (const tab of tabs) {
    if (tab.isActive || tab.isAgent || tab.isAudible || tab.isSleeping) continue;
    if (nowMs - tab.lastActiveAt >= thresholdMs) {
      due.push(tab.id);
    }
  }
  return due;
}

export class ResourceMonitor {
  private timer: NodeJS.Timeout | null = null;
  private sleepMinutes: number;
  private readonly sleepingRamByTab = new Map<string, number>();

  constructor(
    initialSleepMinutes: number,
    private readonly getCandidates: () => SleepCandidate[],
    private readonly putTabToSleep: (id: string) => void,
    private readonly onUpdated: () => void
  ) {
    this.sleepMinutes = initialSleepMinutes;
  }

  start(): void {
    if (this.timer) return;
    // Check every 15s for idle tabs and refresh live RAM metrics
    this.timer = setInterval(() => this.tick(), 15_000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  setSleepMinutes(minutes: number): void {
    this.sleepMinutes = Math.max(0, minutes);
    this.tick();
  }

  getSleepMinutes(): number {
    return this.sleepMinutes;
  }

  clearSavedForTab(id: string): void {
    this.sleepingRamByTab.delete(id);
  }

  getSummary(): ResourceSummary {
    const candidates = this.getCandidates();
    const sleepingCount = candidates.filter((t) => t.isSleeping).length;
    let savedMb = 0;
    for (const val of this.sleepingRamByTab.values()) savedMb += val;
    return computeMemoryStats(app.getAppMetrics(), savedMb, sleepingCount, this.sleepMinutes).summary;
  }

  tick(): void {
    const candidates = this.getCandidates();
    const { ramByPidMb } = computeMemoryStats(app.getAppMetrics(), 0, 0, this.sleepMinutes);
    const dueIds = pickTabsToSleep(candidates, Date.now(), this.sleepMinutes);

    for (const id of dueIds) {
      const tab = candidates.find((c) => c.id === id);
      // Record the tab's actual renderer RAM right before destroying its process
      const measuredMb = tab?.pid ? (ramByPidMb.get(tab.pid) ?? 0) : 0;
      this.sleepingRamByTab.set(id, measuredMb);
      this.putTabToSleep(id);
    }

    this.onUpdated();
  }
}
