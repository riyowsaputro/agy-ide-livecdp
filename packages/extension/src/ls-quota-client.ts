import http from 'node:http';
import https from 'node:https';
import {
  buildOfflineQuotaSnapshot,
  discoverLiveDaemonHubs,
  normalizeQuotaResponse,
  type DaemonHubDescriptor,
  type LiveQuotaSnapshot,
} from './ls-quota-client-pure';

const QUOTA_RPC_PATH = '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary';
const DEFAULT_TIMEOUT_MS = 12_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_CACHE_ENTRIES = 32;

type RpcTransport = 'https' | 'http';

function postLoopbackJson(
  transport: RpcTransport,
  port: number,
  csrfToken: string,
  timeoutMs: number,
): Promise<unknown> {
  const body = '{}';
  const options: https.RequestOptions = {
    hostname: '127.0.0.1',
    port,
    path: QUOTA_RPC_PATH,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body, 'utf8'),
      'Connect-Protocol-Version': '1',
      'X-Codeium-Csrf-Token': csrfToken,
    },
    ...(transport === 'https' ? { rejectUnauthorized: false } : {}),
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err: Error | null, value?: unknown) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(value);
    };

    const req =
      transport === 'https'
        ? https.request(options, handleResponse)
        : http.request(options, handleResponse);

    function handleResponse(res: http.IncomingMessage): void {
      const status = res.statusCode ?? 0;
      const chunks: Buffer[] = [];
      let totalBytes = 0;

      res.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes > MAX_RESPONSE_BYTES) {
          req.destroy(new Error('LS quota response exceeded size limit'));
          return;
        }
        chunks.push(chunk);
      });

      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (status < 200 || status >= 300) {
          finish(new Error(`LS quota RPC HTTP ${status}: ${text.slice(0, 160)}`));
          return;
        }
        try {
          const parsed = text.trim() ? JSON.parse(text) : {};
          finish(null, parsed);
        } catch {
          finish(new Error('Invalid JSON from LS quota RPC'));
        }
      });

      res.on('error', (err) => {
        finish(err instanceof Error ? err : new Error(String(err)));
      });
    }

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`LS quota RPC timed out after ${timeoutMs}ms`));
    });

    req.on('error', (err) => {
      finish(err instanceof Error ? err : new Error(String(err)));
    });

    req.write(body);
    req.end();
  });
}

/**
 * Queries live Antigravity Language Server daemons over loopback `127.0.0.1`
 * for `RetrieveUserQuotaSummary`, caching HTTPS-to-HTTP fallback per daemon hub.
 */
export class LsQuotaClient {
  private readonly transportCache = new Map<string, RpcTransport>();

  public async fetchQuota(options?: {
    daemonDirs?: readonly string[];
    timeoutMs?: number;
  }): Promise<LiveQuotaSnapshot> {
    const hubs = await discoverLiveDaemonHubs({
      daemonDirs: options?.daemonDirs,
    });

    if (hubs.length === 0) {
      return buildOfflineQuotaSnapshot('No live Antigravity language server daemon found');
    }

    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let lastError: string | null = null;

    for (const hub of hubs) {
      try {
        const raw = await this.queryHubWithFallback(hub, timeoutMs);
        return normalizeQuotaResponse(raw, hub);
      } catch (err: unknown) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    return buildOfflineQuotaSnapshot(lastError ?? 'No live language server hub responded');
  }

  private async queryHubWithFallback(
    hub: DaemonHubDescriptor,
    timeoutMs: number,
  ): Promise<unknown> {
    const cacheKey = `${hub.pid}:${hub.httpsPort ?? ''}:${hub.httpPort ?? ''}`;
    const cached = this.transportCache.get(cacheKey);

    const attempts: Array<{ transport: RpcTransport; port: number }> = [];
    if (cached === 'http' && hub.httpPort !== null) {
      attempts.push({ transport: 'http', port: hub.httpPort });
      if (hub.httpsPort !== null) {
        attempts.push({ transport: 'https', port: hub.httpsPort });
      }
    } else {
      if (hub.httpsPort !== null) {
        attempts.push({ transport: 'https', port: hub.httpsPort });
      }
      if (hub.httpPort !== null) {
        attempts.push({ transport: 'http', port: hub.httpPort });
      }
    }

    let lastErr: Error = new Error('No loopback port available on daemon hub');
    for (const attempt of attempts) {
      try {
        const payload = await postLoopbackJson(
          attempt.transport,
          attempt.port,
          hub.csrfToken,
          timeoutMs,
        );
        this.rememberTransport(cacheKey, attempt.transport);
        return payload;
      } catch (err: unknown) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }

    throw lastErr;
  }

  private rememberTransport(key: string, transport: RpcTransport): void {
    if (this.transportCache.size >= MAX_CACHE_ENTRIES && !this.transportCache.has(key)) {
      const oldest = this.transportCache.keys().next().value;
      if (oldest !== undefined) {
        this.transportCache.delete(oldest);
      }
    }
    this.transportCache.set(key, transport);
  }
}
