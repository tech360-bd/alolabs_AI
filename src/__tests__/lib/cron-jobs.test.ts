import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock @/lib/db for pre-registered jobs that import it. `settings.findMany` is
// what the emergency-control state loader reads: no rows means no control is
// engaged, and a rejected read means the scheduler must fail closed.
const settingsFindMany = vi.hoisted(() => vi.fn());
const auditEventCreate = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({
  db: {
    notification: {
      deleteMany: vi.fn().mockResolvedValue({ count: 5 }),
    },
    settings: {
      findMany: settingsFindMany,
    },
    // Every job an emergency control refuses is recorded here.
    auditEvent: {
      create: auditEventCreate,
    },
  },
}));

// Must reset modules to get a clean registry for each test
let scheduleJob: typeof import('@/lib/cron-jobs').scheduleJob;
let listJobs: typeof import('@/lib/cron-jobs').listJobs;
let runJob: typeof import('@/lib/cron-jobs').runJob;
let startAll: typeof import('@/lib/cron-jobs').startAll;
let stopAll: typeof import('@/lib/cron-jobs').stopAll;
let parseCronToInterval: typeof import('@/lib/cron-jobs').parseCronToInterval;
let MAINTENANCE_JOB_NAMES: typeof import('@/lib/cron-jobs').MAINTENANCE_JOB_NAMES;

describe('Cron Jobs', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    settingsFindMany.mockReset();
    settingsFindMany.mockResolvedValue([]);
    auditEventCreate.mockReset();
    auditEventCreate.mockResolvedValue({ id: 'audit-1' });
    // Dynamic import to get fresh module state
    vi.resetModules();
    const mod = await import('@/lib/cron-jobs');
    scheduleJob = mod.scheduleJob;
    listJobs = mod.listJobs;
    runJob = mod.runJob;
    startAll = mod.startAll;
    stopAll = mod.stopAll;
    parseCronToInterval = mod.parseCronToInterval;
    MAINTENANCE_JOB_NAMES = mod.MAINTENANCE_JOB_NAMES;
  });

  afterEach(() => {
    stopAll();
    vi.useRealTimers();
  });

  // ─── parseCronToInterval ────────────────────────────────────────

  describe('parseCronToInterval', () => {
    it('should parse "* * * * *" (every minute) → 60000ms', () => {
      expect(parseCronToInterval('* * * * *')).toBe(60_000);
    });

    it('should parse "*/5 * * * *" (every 5 min) → 300000ms', () => {
      expect(parseCronToInterval('*/5 * * * *')).toBe(5 * 60_000);
    });

    it('should parse "*/15 * * * *" (every 15 min) → 900000ms', () => {
      expect(parseCronToInterval('*/15 * * * *')).toBe(15 * 60_000);
    });

    it('should parse "*/30 * * * *" (every 30 min) → 1800000ms', () => {
      expect(parseCronToInterval('*/30 * * * *')).toBe(30 * 60_000);
    });

    it('should parse "0 * * * *" (every hour) → 3600000ms', () => {
      expect(parseCronToInterval('0 * * * *')).toBe(3_600_000);
    });

    it('should parse "30 * * * *" (hourly at :30) → 3600000ms', () => {
      expect(parseCronToInterval('30 * * * *')).toBe(3_600_000);
    });

    it('should parse "*/10 * * * *" (every 10 min) → 600000ms', () => {
      expect(parseCronToInterval('*/10 * * * *')).toBe(10 * 60_000);
    });

    it('should parse 6-field "*/10 * * * * *" (every 10 sec) → 10000ms', () => {
      expect(parseCronToInterval('*/10 * * * * *')).toBe(10_000);
    });

    it('should throw for unsupported 6-field expression', () => {
      expect(() => parseCronToInterval('0 0 * * * *')).toThrow('Unsupported 6-field');
    });

    it('should throw for invalid field count (3 fields)', () => {
      expect(() => parseCronToInterval('* * *')).toThrow('Invalid cron expression');
    });

    it('should throw for unsupported expression', () => {
      expect(() => parseCronToInterval('0 0 1 * *')).toThrow('Unsupported cron expression');
    });
  });

  // ─── scheduleJob & listJobs ─────────────────────────────────────

  describe('scheduleJob and listJobs', () => {
    it('should register a job and appear in listJobs', () => {
      scheduleJob('test-job', '*/5 * * * *', async () => 'ok');
      const jobs = listJobs();
      const found = jobs.find((j) => j.name === 'test-job');
      expect(found).toBeDefined();
      expect(found!.schedule).toBe('*/5 * * * *');
      expect(found!.intervalMs).toBe(300_000);
      expect(found).not.toHaveProperty('timer'); // listJobs omits handler & timer
    });

    it('should have pre-registered jobs from module load', () => {
      const jobs = listJobs();
      const names = jobs.map((j) => j.name);
      expect(names).toContain('session-cleanup');
      expect(names).toContain('usage-aggregation');
      expect(names).toContain('health-check');
      expect(names).toContain('notification-cleanup');
    });

    it('should compute correct intervals for pre-registered jobs', () => {
      const jobs = listJobs();
      const sessionCleanup = jobs.find((j) => j.name === 'session-cleanup');
      expect(sessionCleanup!.intervalMs).toBe(15 * 60_000);

      const usageAgg = jobs.find((j) => j.name === 'usage-aggregation');
      expect(usageAgg!.intervalMs).toBe(3_600_000);

      const healthCheck = jobs.find((j) => j.name === 'health-check');
      expect(healthCheck!.intervalMs).toBe(5 * 60_000);

      const notifCleanup = jobs.find((j) => j.name === 'notification-cleanup');
      expect(notifCleanup!.intervalMs).toBe(30 * 60_000);
    });
  });

  // ─── runJob ──────────────────────────────────────────────────────

  describe('runJob', () => {
    it('should throw for unregistered job', async () => {
      await expect(runJob('nonexistent')).rejects.toThrow('not registered');
    });

    it('should execute handler and return result', async () => {
      scheduleJob('manual-test', '*/5 * * * *', async () => ({ done: true }));
      const result = await runJob('manual-test') as any;
      expect(result.success).toBe(true);
      expect(result.result).toEqual({ done: true });
      expect(typeof result.durationMs).toBe('number');
    });

    it('should update lastRunAt after execution', async () => {
      scheduleJob('timing-test', '* * * * *', async () => null);
      await runJob('timing-test');
      const jobs = listJobs();
      const job = jobs.find((j) => j.name === 'timing-test');
      expect(job!.lastRunAt).not.toBeNull();
      expect(job!.lastRunAt).toBeInstanceOf(Date);
    });

    it('should update nextRunAt after execution', async () => {
      scheduleJob('next-run-test', '* * * * *', async () => null);
      await runJob('next-run-test');
      const jobs = listJobs();
      const job = jobs.find((j) => j.name === 'next-run-test');
      expect(job!.nextRunAt).not.toBeNull();
      expect(job!.nextRunAt).toBeInstanceOf(Date);
    });

    it('should throw if handler throws', async () => {
      scheduleJob('failing-job', '* * * * *', async () => {
        throw new Error('handler failed');
      });
      await expect(runJob('failing-job')).rejects.toThrow('handler failed');
    });

    // ─── Emergency controls ────────────────────────────────────────
    // Scheduled work is unattended execution: a global stop, a queue stop or an
    // unreadable emergency state must pause it instead of running the handler.

    it('should not run a job while a global emergency stop is engaged', async () => {
      const handler = vi.fn().mockResolvedValue({ done: true });
      scheduleJob('stopped-job', '*/5 * * * *', handler);
      settingsFindMany.mockResolvedValue([
        { key: 'emergency_global_stop', value: JSON.stringify({ enabled: true }) },
      ]);

      const result = await runJob('stopped-job') as any;
      expect(result.success).toBe(false);
      expect(result.skipped).toBe('emergency');
      expect(handler).not.toHaveBeenCalled();
    });

    it('should not run a job while queues are stopped', async () => {
      const handler = vi.fn().mockResolvedValue({ done: true });
      scheduleJob('queue-stopped-job', '*/5 * * * *', handler);
      settingsFindMany.mockResolvedValue([
        { key: 'emergency:stop_queues', value: 'true' },
      ]);

      const result = await runJob('queue-stopped-job') as any;
      expect(result.skipped).toBe('emergency');
      expect(handler).not.toHaveBeenCalled();
    });

    it('should not run a job when the emergency state cannot be read', async () => {
      const handler = vi.fn().mockResolvedValue({ done: true });
      scheduleJob('unreadable-state-job', '*/5 * * * *', handler);
      settingsFindMany.mockRejectedValue(new Error('settings table unavailable'));

      const result = await runJob('unreadable-state-job') as any;
      expect(result.skipped).toBe('emergency');
      expect(handler).not.toHaveBeenCalled();
    });

    it('should run a job again once the stop is lifted', async () => {
      const handler = vi.fn().mockResolvedValue({ done: true });
      scheduleJob('resumed-job', '*/5 * * * *', handler);
      settingsFindMany.mockResolvedValue([
        { key: 'emergency_global_stop', value: JSON.stringify({ enabled: true }) },
      ]);
      expect((await runJob('resumed-job') as any).skipped).toBe('emergency');

      // The loader caches the state for 5 s; a lift reaches every reader
      // within that window (immediately in the process that made the change).
      await vi.advanceTimersByTimeAsync(6_000);
      settingsFindMany.mockResolvedValue([
        { key: 'emergency_global_stop', value: JSON.stringify({ enabled: false }) },
      ]);
      const result = await runJob('resumed-job') as any;
      expect(result.success).toBe(true);
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it('the scheduler does not fire a handler while a stop is engaged', async () => {
      const handler = vi.fn().mockResolvedValue(undefined);
      scheduleJob('interval-stopped-job', '* * * * *', handler);
      settingsFindMany.mockResolvedValue([
        { key: 'emergency_global_stop', value: JSON.stringify({ enabled: true }) },
      ]);
      startAll();

      await vi.advanceTimersByTimeAsync(60_000);
      expect(handler).not.toHaveBeenCalled();

      settingsFindMany.mockResolvedValue([]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(handler).toHaveBeenCalledTimes(1);
    });

    // ─── Maintenance allowlist and the audit trail (F-11) ──────────────
    // A stop freezes unattended work, not the maintenance an incident response
    // depends on, and every refusal is recorded instead of vanishing.

    it('records an audit event for every job an emergency stop refuses', async () => {
      const handler = vi.fn();
      scheduleJob('audited-job', '*/5 * * * *', handler);
      settingsFindMany.mockResolvedValue([
        { key: 'emergency_global_stop', value: JSON.stringify({ enabled: true }) },
      ]);

      const result = await runJob('audited-job') as any;
      expect(result.skipped).toBe('emergency');
      expect(handler).not.toHaveBeenCalled();
      expect(auditEventCreate).toHaveBeenCalledTimes(1);
      const data = auditEventCreate.mock.calls[0][0].data;
      expect(data.action).toBe('emergency.cron_skipped');
      expect(data.resource).toBe('cron-job');
      expect(data.resourceId).toBe('audited-job');
      expect(JSON.parse(data.details)).toMatchObject({
        job: 'audited-job',
        trigger: 'manual',
        reason: result.reason,
      });
    });

    it('records an audit event when the state cannot be read', async () => {
      scheduleJob('unreadable-audited-job', '*/5 * * * *', vi.fn());
      settingsFindMany.mockRejectedValue(new Error('settings table unavailable'));

      expect((await runJob('unreadable-audited-job') as any).skipped).toBe('emergency');
      expect(auditEventCreate).toHaveBeenCalledTimes(1);
      expect(auditEventCreate.mock.calls[0][0].data.action).toBe('emergency.cron_skipped');
    });

    it('keeps running the maintenance jobs during a global stop, a queue stop and an unreadable state', async () => {
      const states: Array<() => void> = [
        () => settingsFindMany.mockResolvedValue([
          { key: 'emergency_global_stop', value: JSON.stringify({ enabled: true }) },
        ]),
        () => settingsFindMany.mockResolvedValue([
          { key: 'emergency:stop_queues', value: 'true' },
        ]),
        () => settingsFindMany.mockRejectedValue(new Error('settings table unavailable')),
      ];

      for (const name of MAINTENANCE_JOB_NAMES) {
        for (const engage of states) {
          const handler = vi.fn().mockResolvedValue({ ok: true });
          scheduleJob(name, '*/5 * * * *', handler);
          engage();
          const result = await runJob(name) as any;
          expect(result.success, `${name} under ${engage}`).toBe(true);
          expect(handler, `${name} under ${engage}`).toHaveBeenCalledTimes(1);
          expect(auditEventCreate, `${name} under ${engage}`).not.toHaveBeenCalled();
        }
      }
    });

    it('treats discovery and unknown jobs as work, not maintenance', async () => {
      settingsFindMany.mockResolvedValue([
        { key: 'emergency_global_stop', value: JSON.stringify({ enabled: true }) },
      ]);
      for (const name of ['weekly-model-discovery', 'some-new-job']) {
        const handler = vi.fn();
        scheduleJob(name, '*/5 * * * *', handler);
        expect((await runJob(name) as any).skipped, name).toBe('emergency');
        expect(handler, name).not.toHaveBeenCalled();
      }
      expect(auditEventCreate).toHaveBeenCalledTimes(2);
    });

    it('a failed audit write does not turn a skip into a run', async () => {
      const handler = vi.fn();
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      scheduleJob('audit-failure-job', '*/5 * * * *', handler);
      settingsFindMany.mockResolvedValue([
        { key: 'emergency_global_stop', value: JSON.stringify({ enabled: true }) },
      ]);
      auditEventCreate.mockRejectedValue(new Error('audit table unavailable'));

      try {
        const result = await runJob('audit-failure-job') as any;
        expect(result.skipped).toBe('emergency');
        expect(handler).not.toHaveBeenCalled();
        expect(logged).toHaveBeenCalled();
      } finally {
        logged.mockRestore();
      }
    });

    it('the scheduler audits each refused tick', async () => {
      const handler = vi.fn().mockResolvedValue(undefined);
      scheduleJob('interval-audited-job', '* * * * *', handler);
      settingsFindMany.mockResolvedValue([
        { key: 'emergency_global_stop', value: JSON.stringify({ enabled: true }) },
      ]);
      startAll();

      await vi.advanceTimersByTimeAsync(60_000);
      expect(handler).not.toHaveBeenCalled();
      expect(auditEventCreate).toHaveBeenCalledTimes(1);
      expect(JSON.parse(auditEventCreate.mock.calls[0][0].data.details)).toMatchObject({
        job: 'interval-audited-job',
        trigger: 'scheduled',
      });
    });

    it('the scheduler keeps ticking maintenance jobs while a stop is engaged', async () => {
      const handler = vi.fn().mockResolvedValue(undefined);
      scheduleJob('health-check', '* * * * *', handler);
      settingsFindMany.mockResolvedValue([
        { key: 'emergency_global_stop', value: JSON.stringify({ enabled: true }) },
      ]);
      startAll();

      await vi.advanceTimersByTimeAsync(60_000);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(auditEventCreate).not.toHaveBeenCalled();
    });
  });

  // ─── startAll & stopAll ─────────────────────────────────────────

  describe('startAll and stopAll', () => {
    it('startAll should set timers on all jobs', () => {
      const handler = vi.fn().mockResolvedValue(undefined);
      scheduleJob('start-test', '*/5 * * * *', handler);
      startAll();

      const jobs = listJobs();
      // After startAll, the internal registry should have timers set
      // listJobs omits timer, so we check behavior instead
      // The timer is set internally; we verify stopAll clears it.
    });

    it('stopAll should clear all timers', () => {
      scheduleJob('stop-test', '* * * * *', vi.fn());
      startAll();
      stopAll();

      // After stop, nextRunAt should be null for all
      const jobs = listJobs();
      // nextRunAt is set to null in the CronJob object when stopped
      // but listJobs returns a snapshot. The actual timer in the registry
      // should be null. We can't directly access it, so we verify no crash.
      expect(jobs.length).toBeGreaterThan(0);
    });

    it('should not create duplicate timers if startAll called twice', () => {
      scheduleJob('dedup-test', '*/5 * * * *', vi.fn());
      startAll();
      startAll(); // second call should skip already-running jobs
      stopAll();
      // No assertions needed beyond no crash
    });
  });
});
