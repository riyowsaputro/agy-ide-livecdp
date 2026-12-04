import type { CdpHealthState, CdpStatus } from '@agide-appearance/shared';
import { isCdpStatusFresh, validateCdpStatus } from '@agide-appearance/shared';

export interface CdpHealthSnapshot {
  state: CdpHealthState;
  connected: boolean;
  mode: 'cdp' | 'native';
  hasAgentTarget: boolean;
  ideRunningWithoutDebugPort: boolean;
  status: CdpStatus | null;
  reason: string;
}

/**
 * Evaluates raw `cdp-status.json` content into a normalized connection snapshot
 * checking schema validity, 15s heartbeat freshness, PID liveness, port/target attachment,
 * and lastError presence.
 */
export function evaluateCdpHealth(
  rawStatus: unknown,
  options?: {
    nowMs?: number;
    isPidAliveFn?: (pid: number) => boolean;
  },
): CdpHealthSnapshot {
  if (rawStatus === null || rawStatus === undefined) {
    return {
      state: 'disconnected',
      connected: false,
      mode: 'native',
      hasAgentTarget: false,
      ideRunningWithoutDebugPort: false,
      status: null,
      reason: 'No CDP companion status file found',
    };
  }

  const validated = validateCdpStatus(rawStatus);
  if (!validated.ok) {
    return {
      state: 'disconnected',
      connected: false,
      mode: 'native',
      hasAgentTarget: false,
      ideRunningWithoutDebugPort: false,
      status: null,
      reason: `Invalid CDP status: ${validated.errors[0] ?? 'unknown error'}`,
    };
  }

  const status = validated.value;
  const fresh = isCdpStatusFresh(
    status,
    options?.nowMs,
    options?.isPidAliveFn,
  );

  if (!fresh) {
    return {
      state: 'disconnected',
      connected: false,
      mode: 'native',
      hasAgentTarget: false,
      ideRunningWithoutDebugPort: false,
      status,
      reason: 'CDP companion heartbeat is stale or process is not running',
    };
  }

  const hasAgentTarget = Boolean(
    status.hasAgentTarget ||
      status.attachedTargets.some(
        (target) => target.type === 'antigravity-panel' || target.type === 'jetski',
      ),
  );
  const ideRunningWithoutDebugPort = Boolean(status.ideRunningWithoutDebugPort);

  if (status.lastError) {
    return {
      state: 'stale_debug_port',
      connected: false,
      mode: 'native',
      hasAgentTarget,
      ideRunningWithoutDebugPort,
      status,
      reason: status.lastError,
    };
  }

  if (
    ideRunningWithoutDebugPort ||
    status.cdpPort === null ||
    status.attachedTargets.length === 0
  ) {
    return {
      state: 'waiting_for_ide_debug_port',
      connected: false,
      mode: 'native',
      hasAgentTarget,
      ideRunningWithoutDebugPort,
      status,
      reason: ideRunningWithoutDebugPort
        ? 'Antigravity IDE is running without --remote-debugging-port=0'
        : 'Waiting for Antigravity IDE debug port and attached targets',
    };
  }

  return {
    state: 'attached',
    connected: true,
    mode: 'cdp',
    hasAgentTarget,
    ideRunningWithoutDebugPort: false,
    status,
    reason: 'CDP companion connected',
  };
}
