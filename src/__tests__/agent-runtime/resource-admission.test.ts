import { describe, expect, it } from 'vitest';
import {
  evaluateResourceAdmission,
  measureRuntimeResources,
  ResourceAdmissionError,
  resourceAdmissionPolicy,
  type ResourceMeasurements,
} from '@/lib/agent-runtime/resource-admission';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

function measurements(overrides: Partial<ResourceMeasurements> = {}): ResourceMeasurements {
  return {
    capturedAt: '2026-12-02T00:00:00.000Z',
    cpu: { effectiveCores: 4, loadAverage1m: 1, quotaCores: 4, cpusetCores: 4 },
    memory: {
      hostAvailableBytes: 12 * GIB,
      cgroupLimitBytes: 16 * GIB,
      cgroupUsedBytes: 4 * GIB,
      cgroupLimitStatus: 'finite',
      effectiveAvailableBytes: 12 * GIB,
    },
    disk: { availableBytes: 39 * GIB },
    sources: { cgroupV2: 'measured', storage: 'measured' },
    ...overrides,
  };
}

const policy = resourceAdmissionPolicy({
  AGENT_RUNTIME_RESOURCE_RESERVE_MEMORY_MB: '4096',
  AGENT_RUNTIME_RESOURCE_RESERVE_DISK_GB: '15',
  AGENT_RUNTIME_MEMORY_PER_WORKER_MB: '1024',
  AGENT_RUNTIME_MAX_PARALLEL_TASKS: '4',
});

describe('resource-aware AgentOS admission', () => {
  it('admits no more workers than the measured CPU and RAM headroom allow', () => {
    const result = evaluateResourceAdmission(measurements(), policy);
    expect(result.admitted).toBe(true);
    expect(result.maxAdmittedWorkers).toBe(4);
    expect(result.policy.reservedMemoryBytes).toBe(4 * GIB);
    expect(result.policy.reservedDiskBytes).toBe(15 * GIB);
  });

  it('queues work when the protected memory reserve would be breached', () => {
    const result = evaluateResourceAdmission(measurements({
      memory: {
        hostAvailableBytes: 2.8 * GIB,
        cgroupLimitBytes: 8 * GIB,
        cgroupUsedBytes: 5.2 * GIB,
        cgroupLimitStatus: 'finite',
        effectiveAvailableBytes: 2.8 * GIB,
      },
    }), policy);
    expect(result.admitted).toBe(false);
    expect(result.maxAdmittedWorkers).toBe(0);
    expect(result.reason).toContain('only 2.8 GiB RAM is available');
  });

  it('blocks new worker admission below the protected disk reserve', () => {
    const result = evaluateResourceAdmission(measurements({ disk: { availableBytes: 14 * GIB } }), policy);
    expect(result.admitted).toBe(false);
    expect(result.reason).toContain('protected reserve is 15.0 GiB');
  });

  it('fails closed when CPU, memory, or disk measurements are unknown', () => {
    const result = evaluateResourceAdmission(measurements({
      cpu: { effectiveCores: null, loadAverage1m: null, quotaCores: null, cpusetCores: null },
      memory: { hostAvailableBytes: null, cgroupLimitBytes: null, cgroupUsedBytes: null, cgroupLimitStatus: 'unavailable', effectiveAvailableBytes: null },
      disk: { availableBytes: null },
      sources: { cgroupV2: 'unavailable', storage: 'unavailable' },
    }), policy);
    expect(result.admitted).toBe(false);
    expect(result.reason).toContain('available memory is unknown');
    expect(result.reason).toContain('available disk is unknown');
    expect(result.reason).toContain('effective CPU capacity is unknown');
  });

  it('limits parallel workers when measured CPU load is saturated', () => {
    const result = evaluateResourceAdmission(measurements({ cpu: {
      effectiveCores: 2,
      loadAverage1m: 3,
      quotaCores: 2,
      cpusetCores: 2,
    } }), policy);
    expect(result.admitted).toBe(false);
    expect(result.reason).toContain('CPU load (3.00)');
  });

  it('bounds unsafe environment values and starts with one worker by default', () => {
    const defaults = resourceAdmissionPolicy({});
    expect(defaults.configuredMaxWorkers).toBe(1);
    expect(defaults.reservedMemoryBytes).toBe(4 * GIB);
    expect(defaults.reservedDiskBytes).toBe(15 * GIB);
    expect(defaults.memoryPerWorkerBytes).toBe(6 * 1024 * MIB);

    const bounded = resourceAdmissionPolicy({
      AGENT_RUNTIME_MAX_PARALLEL_TASKS: '999',
      AGENT_RUNTIME_MEMORY_PER_WORKER_MB: '1',
    });
    expect(bounded.configuredMaxWorkers).toBe(16);
    expect(bounded.memoryPerWorkerBytes).toBe(64 * MIB);
    expect(resourceAdmissionPolicy({ AGENT_RUNTIME_MAX_PARALLEL_TASKS: '0' }).configuredMaxWorkers).toBe(0);
  });

  it('represents a resource refusal with a stable, machine-readable error code', () => {
    const decision = evaluateResourceAdmission(measurements({
      memory: {
        hostAvailableBytes: 2 * GIB,
        cgroupLimitBytes: 8 * GIB,
        cgroupUsedBytes: 6 * GIB,
        cgroupLimitStatus: 'finite',
        effectiveAvailableBytes: 2 * GIB,
      },
    }), policy);
    const error = new ResourceAdmissionError(decision);
    expect(error.name).toBe('ResourceAdmissionError');
    expect(error.code).toBe('RESOURCE_CAPACITY');
    expect(error.message).toContain('configured reserve');
  });

  it('collects a bounded, redacted runtime snapshot without shelling out', () => {
    const snapshot = measureRuntimeResources();
    expect(snapshot.capturedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(snapshot.cpu.effectiveCores === null || snapshot.cpu.effectiveCores > 0).toBe(true);
    expect(snapshot.memory.hostAvailableBytes === null || snapshot.memory.hostAvailableBytes >= 0).toBe(true);
    expect(snapshot.disk.availableBytes === null || snapshot.disk.availableBytes >= 0).toBe(true);
    expect(JSON.stringify(snapshot)).not.toContain(process.cwd());
  });
});
