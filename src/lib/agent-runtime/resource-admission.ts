import { readFileSync, statfsSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import os from 'node:os';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const MAX_PARALLEL_WORKERS = 16;

export interface ResourceMeasurements {
  capturedAt: string;
  cpu: {
    effectiveCores: number | null;
    loadAverage1m: number | null;
    quotaCores: number | null;
    cpusetCores: number | null;
  };
  memory: {
    hostAvailableBytes: number | null;
    cgroupLimitBytes: number | null;
    cgroupUsedBytes: number | null;
    cgroupLimitStatus: 'finite' | 'unlimited' | 'unavailable';
    effectiveAvailableBytes: number | null;
  };
  disk: { availableBytes: number | null };
  sources: { cgroupV2: 'measured' | 'unavailable'; storage: 'measured' | 'unavailable' };
}

export interface ResourceAdmissionPolicy {
  reservedMemoryBytes: number;
  reservedDiskBytes: number;
  memoryPerWorkerBytes: number;
  configuredMaxWorkers: number;
  /** Records the effective, bounded settings used for this decision. */
  source: 'environment-and-defaults';
}

export interface ResourceAdmissionDecision {
  admitted: boolean;
  maxAdmittedWorkers: number;
  reason: string;
  measurements: ResourceMeasurements;
  policy: ResourceAdmissionPolicy;
}

export class ResourceAdmissionError extends Error {
  readonly code = 'RESOURCE_CAPACITY';

  constructor(readonly decision: ResourceAdmissionDecision) {
    super(decision.reason);
    this.name = 'ResourceAdmissionError';
  }
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return null;
  }
}

function positiveNumber(value: string | null): number | null {
  if (!value || !/^\d+(?:\.\d+)?$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function nonNegativeNumber(value: string | null): number | null {
  if (!value || !/^\d+(?:\.\d+)?$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function cgroupV2Directories(): string[] | null {
  const membership = readText('/proc/self/cgroup');
  const line = membership?.split('\n').find((item) => item.startsWith('0::'));
  if (!line) return null;
  const groupPath = line.slice(3);
  if (!groupPath.startsWith('/') || groupPath.split('/').includes('..')) return null;
  const mount = resolve('/sys/fs/cgroup');
  const directory = resolve(mount, `.${groupPath}`);
  const relativePath = relative(mount, directory);
  if (isAbsolute(relativePath) || relativePath === '..' || relativePath.startsWith(`..${sep}`)) return null;

  const directories: string[] = [];
  let current = directory;
  while (true) {
    directories.push(current);
    if (current === mount) break;
    const parent = resolve(current, '..');
    if (parent === current || (parent !== mount && !parent.startsWith(`${mount}${sep}`))) return null;
    current = parent;
  }
  return directories;
}

function cgroupCpuQuotaCores(directories: string[] | null): number | null {
  if (!directories) return null;
  const limits = directories.map((directory) => {
    const contents = readText(resolve(directory, 'cpu.max'));
    if (!contents) return null;
    const [quotaText, periodText] = contents.split(/\s+/);
    if (quotaText === 'max') return null;
    const quota = positiveNumber(quotaText ?? null);
    const period = positiveNumber(periodText ?? null);
    return quota && period ? quota / period : null;
  }).filter((value): value is number => value !== null && Number.isFinite(value) && value > 0);
  return limits.length ? Math.min(...limits) : null;
}

function countCpuSet(value: string | null): number | null {
  if (!value || value.length > 256) return null;
  let count = 0;
  for (const part of value.split(',')) {
    const range = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!range) return null;
    const start = Number(range[1]);
    const end = Number(range[2] ?? range[1]);
    if (end < start || end - start > 4096) return null;
    count += end - start + 1;
  }
  return count > 0 ? count : null;
}

function cgroupMemory(directories: string[] | null): {
  limitBytes: number | null;
  usedBytes: number | null;
  remainingBytes: number | null;
  status: 'finite' | 'unlimited' | 'unavailable';
} {
  if (!directories?.length) {
    return { limitBytes: null, usedBytes: null, remainingBytes: null, status: 'unavailable' };
  }

  const limits = directories.map((directory) => readText(resolve(directory, 'memory.max')));
  const candidates: Array<{ limitBytes: number; usedBytes: number; remainingBytes: number }> = [];
  for (let index = 0; index < directories.length; index++) {
    const limitText = limits[index];
    // A controller file can be absent on an ancestor where that controller is
    // not enabled. Any finite readable ancestor is still applied below.
    if (limitText === null || limitText === 'max') continue;
    const limitBytes = nonNegativeNumber(limitText);
    const usedBytes = nonNegativeNumber(readText(resolve(directories[index], 'memory.current')));
    if (limitBytes === null || usedBytes === null) {
      return { limitBytes: null, usedBytes: null, remainingBytes: null, status: 'unavailable' };
    }
    candidates.push({ limitBytes, usedBytes, remainingBytes: Math.max(0, limitBytes - usedBytes) });
  }
  if (candidates.length) {
    return { ...candidates.reduce((tightest, current) => current.remainingBytes < tightest.remainingBytes ? current : tightest), status: 'finite' };
  }
  if (limits.every((limit) => limit === 'max')) {
    return { limitBytes: null, usedBytes: null, remainingBytes: null, status: 'unlimited' };
  }
  return { limitBytes: null, usedBytes: null, remainingBytes: null, status: 'unavailable' };
}

export function resourceAdmissionPolicy(env: Partial<NodeJS.ProcessEnv> = process.env): ResourceAdmissionPolicy {
  const integer = (name: string, fallback: number, min: number, max: number) => {
    const raw = env[name];
    if (!raw || !/^\d+$/.test(raw)) return fallback;
    return Math.max(min, Math.min(max, Number(raw)));
  };
  return {
    reservedMemoryBytes: integer('AGENT_RUNTIME_RESOURCE_RESERVE_MEMORY_MB', 4096, 0, 1_048_576) * MIB,
    reservedDiskBytes: integer('AGENT_RUNTIME_RESOURCE_RESERVE_DISK_GB', 15, 0, 1_048_576) * GIB,
    // Sized conservatively for an 8B-class local model plus a worker/KV-cache margin.
    memoryPerWorkerBytes: integer('AGENT_RUNTIME_MEMORY_PER_WORKER_MB', 6144, 64, 1_048_576) * MIB,
    // Start conservatively. Raising this remains bounded by live CPU, RAM and disk measurements.
    configuredMaxWorkers: integer('AGENT_RUNTIME_MAX_PARALLEL_TASKS', 1, 0, MAX_PARALLEL_WORKERS),
    source: 'environment-and-defaults',
  };
}

export function measureRuntimeResources(storagePath = process.cwd()): ResourceMeasurements {
  const hostAvailableBytes = os.freemem();
  const cgroupDirectories = cgroupV2Directories();
  const currentCgroup = cgroupDirectories?.[0] ?? null;
  const memory = cgroupMemory(cgroupDirectories);
  const quotaCores = cgroupCpuQuotaCores(cgroupDirectories);
  const cpusetCores = currentCgroup
    ? countCpuSet(readText(resolve(currentCgroup, 'cpuset.cpus.effective')))
    : null;
  const affinityCores = typeof os.availableParallelism === 'function'
    ? os.availableParallelism()
    : os.cpus().length;
  const cpuConstraints = [affinityCores, quotaCores, cpusetCores]
    .filter((value): value is number => value !== null && Number.isFinite(value) && value > 0);
  const effectiveCores = cpuConstraints.length ? Math.min(...cpuConstraints) : null;
  const memoryAvailable = memory.status === 'finite'
    ? Math.min(hostAvailableBytes, memory.remainingBytes ?? 0)
    : memory.status === 'unlimited' || process.platform !== 'linux'
      ? hostAvailableBytes
      : null;

  let diskAvailableBytes: number | null = null;
  try {
    const fs = statfsSync(storagePath);
    diskAvailableBytes = Number(fs.bavail) * Number(fs.bsize);
    if (!Number.isFinite(diskAvailableBytes) || diskAvailableBytes < 0) diskAvailableBytes = null;
  } catch {
    // Unknown disk capacity must remain unknown, never treated as unlimited.
  }

  return {
    capturedAt: new Date().toISOString(),
    cpu: {
      effectiveCores: effectiveCores !== null && Number.isFinite(effectiveCores) ? effectiveCores : null,
      loadAverage1m: process.platform === 'win32' ? null : (os.loadavg()[0] ?? null),
      quotaCores,
      cpusetCores,
    },
    memory: {
      hostAvailableBytes: Number.isFinite(hostAvailableBytes) ? hostAvailableBytes : null,
      cgroupLimitBytes: memory.limitBytes,
      cgroupUsedBytes: memory.usedBytes,
      cgroupLimitStatus: memory.status,
      effectiveAvailableBytes: memoryAvailable !== null && Number.isFinite(memoryAvailable) ? memoryAvailable : null,
    },
    disk: { availableBytes: diskAvailableBytes },
    sources: {
      cgroupV2: memory.status !== 'unavailable' || quotaCores !== null || cpusetCores !== null ? 'measured' : 'unavailable',
      storage: diskAvailableBytes === null ? 'unavailable' : 'measured',
    },
  };
}

export function evaluateResourceAdmission(
  measurements: ResourceMeasurements,
  policy: ResourceAdmissionPolicy,
): ResourceAdmissionDecision {
  const reasons: string[] = [];
  const memoryAvailable = measurements.memory.effectiveAvailableBytes;
  const diskAvailable = measurements.disk.availableBytes;
  const cpuCores = measurements.cpu.effectiveCores;

  if (memoryAvailable === null || !Number.isFinite(memoryAvailable)) reasons.push('available memory is unknown');
  if (diskAvailable === null || !Number.isFinite(diskAvailable)) reasons.push('available disk is unknown');
  if (cpuCores === null || !Number.isFinite(cpuCores) || cpuCores <= 0) reasons.push('effective CPU capacity is unknown');

  if (memoryAvailable !== null && memoryAvailable < policy.reservedMemoryBytes) {
    reasons.push(`only ${(memoryAvailable / GIB).toFixed(1)} GiB RAM is available; the configured reserve is ${(policy.reservedMemoryBytes / GIB).toFixed(1)} GiB`);
  }
  if (diskAvailable !== null && diskAvailable < policy.reservedDiskBytes) {
    reasons.push(`only ${(diskAvailable / GIB).toFixed(1)} GiB disk is available; the protected reserve is ${(policy.reservedDiskBytes / GIB).toFixed(1)} GiB`);
  }

  const load = measurements.cpu.loadAverage1m;
  if (cpuCores !== null && load !== null && load >= cpuCores * 1.5) {
    reasons.push(`CPU load (${load.toFixed(2)}) is at or above the admission ceiling for ${cpuCores.toFixed(2)} effective cores`);
  }

  if (reasons.length) {
    return {
      admitted: false,
      maxAdmittedWorkers: 0,
      reason: `Queued: ${reasons.join('; ')}.`,
      measurements,
      policy,
    };
  }

  if (policy.configuredMaxWorkers === 0) {
    return {
      admitted: false,
      maxAdmittedWorkers: 0,
      reason: 'Queued: runtime worker concurrency is explicitly disabled by configuration.',
      measurements,
      policy,
    };
  }

  const memoryWorkers = Math.floor((memoryAvailable! - policy.reservedMemoryBytes) / policy.memoryPerWorkerBytes);
  const cpuWorkers = Math.max(1, Math.floor(cpuCores!));
  const maxAdmittedWorkers = Math.max(0, Math.min(policy.configuredMaxWorkers, memoryWorkers, cpuWorkers));
  if (maxAdmittedWorkers < 1) {
    return {
      admitted: false,
      maxAdmittedWorkers: 0,
      reason: `Queued: RAM headroom after the protected reserve cannot fit one configured worker (${(policy.memoryPerWorkerBytes / MIB).toFixed(0)} MiB).`,
      measurements,
      policy,
    };
  }

  return {
    admitted: true,
    maxAdmittedWorkers,
    reason: `Admitted up to ${maxAdmittedWorkers} worker(s), bounded by measured CPU/RAM/disk and configured reserves.`,
    measurements,
    policy,
  };
}

export function getResourceAdmission(storagePath = process.cwd()): ResourceAdmissionDecision {
  return evaluateResourceAdmission(measureRuntimeResources(storagePath), resourceAdmissionPolicy());
}

export function formatBytesAsGiB(value: number | null): number | null {
  return value === null || !Number.isFinite(value) ? null : Math.round((value / GIB) * 100) / 100;
}
