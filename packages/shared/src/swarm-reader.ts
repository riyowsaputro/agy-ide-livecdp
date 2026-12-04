import fs from 'node:fs';
import path from 'node:path';
import { readJsonSafe } from './atomic-store';
import { getBrainDir } from './paths';

export type SwarmMemberState = 'working' | 'waiting' | 'stopped' | 'killed';

export interface SwarmMemberInfo {
  name: string;
  conversationId: string;
  role: string;
  state: SwarmMemberState;
  model: string | null;
}

export interface SwarmCounts {
  working: number;
  waiting: number;
  stopped: number;
  killed: number;
  total: number;
}

export interface SwarmState {
  isSwarm: boolean;
  swarmId: string | null;
  title: string | null;
  goal: string | null;
  latestBoardSeq: number;
  members: SwarmMemberInfo[];
  counts: SwarmCounts;
}

interface RawSwarmJson {
  swarm_id?: unknown;
}

interface RawMemberEntry {
  conversation_id?: unknown;
  role?: unknown;
  desired_state?: unknown;
  phase?: unknown;
  wake_mode?: unknown;
  killed?: unknown;
  model?: unknown;
  applied_model?: unknown;
  desired_model?: unknown;
}

interface RawMembersJson {
  title?: unknown;
  members?: Record<string, RawMemberEntry>;
}

interface RawPlanJson {
  goal?: {
    title?: unknown;
    line?: unknown;
  };
}

const MAX_BOARD_READ_BYTES = 4 * 1024 * 1024;

function resolveMemberState(entry: RawMemberEntry): SwarmMemberState {
  const phase = typeof entry.phase === 'string' ? entry.phase.toUpperCase() : '';
  const desiredState = typeof entry.desired_state === 'string' ? entry.desired_state.toUpperCase() : '';
  const wakeMode = typeof entry.wake_mode === 'string' ? entry.wake_mode.toLowerCase() : '';

  if (entry.killed === true || phase === 'KILLED' || desiredState === 'KILLED') {
    return 'killed';
  }
  if (phase === 'STOPPED' || desiredState === 'STOPPED') {
    return 'stopped';
  }
  if (wakeMode === 'mentions' || wakeMode === 'anything' || phase === 'WAITING') {
    return 'waiting';
  }
  return 'working';
}

async function readLatestBoardSeq(boardPath: string): Promise<number> {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.lstat(boardPath);
  } catch {
    return 0;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0) return 0;

  let text: string;
  try {
    if (stat.size <= MAX_BOARD_READ_BYTES) {
      text = await fs.promises.readFile(boardPath, 'utf8');
    } else {
      const fh = await fs.promises.open(boardPath, 'r');
      try {
        const buf = Buffer.allocUnsafe(MAX_BOARD_READ_BYTES);
        const { bytesRead } = await fh.read(buf, 0, MAX_BOARD_READ_BYTES, stat.size - MAX_BOARD_READ_BYTES);
        text = buf.subarray(0, bytesRead).toString('utf8');
      } finally {
        await fh.close();
      }
    }
  } catch {
    return 0;
  }

  let maxSeq = 0;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as { seq?: unknown };
      if (typeof obj.seq === 'number' && Number.isFinite(obj.seq) && obj.seq > maxSeq) {
        maxSeq = obj.seq;
      }
    } catch {
      // Ignore partial or malformed lines.
    }
  }
  return maxSeq;
}

/**
 * Reads swarm metadata, member states, plan goal, and latest board sequence directly
 * from `<brainDir>/<conversationId>/.system_generated/swarm/`.
 */
export async function readSwarmState(
  conversationId: string,
  options?: { brainDir?: string },
): Promise<SwarmState> {
  const emptyCounts: SwarmCounts = { working: 0, waiting: 0, stopped: 0, killed: 0, total: 0 };
  if (!conversationId) {
    return {
      isSwarm: false,
      swarmId: null,
      title: null,
      goal: null,
      latestBoardSeq: 0,
      members: [],
      counts: emptyCounts,
    };
  }

  const swarmDir = path.join(options?.brainDir ?? getBrainDir(), conversationId, '.system_generated', 'swarm');
  const [swarmJson, membersJson, planJson, latestBoardSeq] = await Promise.all([
    readJsonSafe<RawSwarmJson>(path.join(swarmDir, 'swarm.json')),
    readJsonSafe<RawMembersJson>(path.join(swarmDir, 'members.json')),
    readJsonSafe<RawPlanJson>(path.join(swarmDir, 'plan.json')),
    readLatestBoardSeq(path.join(swarmDir, 'board.jsonl')),
  ]);

  const members: SwarmMemberInfo[] = [];
  const counts: SwarmCounts = { ...emptyCounts };

  if (membersJson?.members && typeof membersJson.members === 'object') {
    for (const [name, entry] of Object.entries(membersJson.members)) {
      if (!entry || typeof entry !== 'object') continue;
      const state = resolveMemberState(entry);
      const modelRaw = entry.model ?? entry.applied_model ?? entry.desired_model;
      members.push({
        name,
        conversationId: typeof entry.conversation_id === 'string' ? entry.conversation_id : '',
        role: typeof entry.role === 'string' ? entry.role : 'worker',
        state,
        model: typeof modelRaw === 'string' && modelRaw.trim() ? modelRaw.trim() : null,
      });
      counts[state] += 1;
      counts.total += 1;
    }
  }

  const isSwarm = Boolean(swarmJson || membersJson);
  const swarmId = typeof swarmJson?.swarm_id === 'string' ? swarmJson.swarm_id : null;
  const title =
    typeof membersJson?.title === 'string' && membersJson.title.trim()
      ? membersJson.title.trim()
      : typeof planJson?.goal?.title === 'string' && planJson.goal.title.trim()
        ? planJson.goal.title.trim()
        : null;
  const goal =
    typeof planJson?.goal?.line === 'string' && planJson.goal.line.trim()
      ? planJson.goal.line.trim()
      : typeof planJson?.goal?.title === 'string' && planJson.goal.title.trim()
        ? planJson.goal.title.trim()
        : null;

  return {
    isSwarm,
    swarmId,
    title,
    goal,
    latestBoardSeq,
    members,
    counts,
  };
}
