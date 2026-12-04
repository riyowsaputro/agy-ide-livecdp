'use strict';

const { EventEmitter } = require('node:events');

const DEFAULT_CONNECT_TIMEOUT_MS = 5000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10000;

/**
 * Validates that a CDP WebSocket URL is strictly loopback `ws://127.0.0.1:<port>/...` with no credentials.
 */
function validateLoopbackWsUrl(wsUrl) {
  if (typeof wsUrl !== 'string' || wsUrl.trim().length === 0) {
    throw new Error('Invalid CDP WebSocket URL: expected non-empty string');
  }
  let parsed;
  try {
    parsed = new URL(wsUrl);
  } catch (err) {
    throw new Error(`Invalid CDP WebSocket URL "${wsUrl}": ${err.message}`);
  }
  if (parsed.protocol !== 'ws:') {
    throw new Error(`Rejected non-ws CDP protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Rejected CDP WebSocket URL containing credentials');
  }
  if (parsed.hostname !== '127.0.0.1') {
    throw new Error(`Rejected non-loopback CDP host: ${parsed.hostname}`);
  }
  const port = Number(parsed.port);
  if (!parsed.port || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Rejected invalid CDP port: ${parsed.port}`);
  }
  if (!parsed.pathname || !parsed.pathname.startsWith('/')) {
    throw new Error(`Rejected invalid CDP path: ${parsed.pathname}`);
  }
  return parsed.toString();
}

/**
 * Native Node 22+ WebSocket CDP client with monotonic IDs, timeouts, and fail-all-pending on close/error.
 */
class CdpConnection extends EventEmitter {
  constructor(wsUrl, options = {}) {
    super();
    this.wsUrl = validateLoopbackWsUrl(wsUrl);
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.WebSocketImpl = options.WebSocketImpl ?? globalThis.WebSocket;
    if (typeof this.WebSocketImpl !== 'function') {
      throw new Error('Global WebSocket is unavailable; Node 22+ is required');
    }
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
  }

  get isOpen() {
    return Boolean(this.ws && this.ws.readyState === 1 && !this.closed);
  }

  connect() {
    if (this.ws) {
      return Promise.reject(new Error('CDP connection already initialized'));
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new this.WebSocketImpl(this.wsUrl);
      this.ws = ws;

      const connectTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const err = new Error(`CDP connect timed out after ${this.connectTimeoutMs}ms`);
        this._failAllPending(err);
        try {
          ws.close();
        } catch {
          // ignore close errors during timeout
        }
        reject(err);
      }, this.connectTimeoutMs);
      if (typeof connectTimer.unref === 'function') {
        connectTimer.unref();
      }

      const handleOpen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(connectTimer);
        this.emit('open');
        resolve(this);
      };

      const handleMessage = (event) => {
        const raw = typeof event?.data === 'string' ? event.data : String(event?.data ?? '');
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }
        if (typeof msg.id === 'number') {
          const entry = this.pending.get(msg.id);
          if (!entry) return;
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            const err = new Error(msg.error.message || `CDP error on ${entry.method}`);
            err.code = msg.error.code;
            err.data = msg.error.data;
            entry.reject(err);
          } else {
            entry.resolve(msg.result);
          }
          return;
        }
        if (typeof msg.method === 'string') {
          this.emit(msg.method, msg.params || {}, msg.sessionId);
          this.emit('event', msg);
        }
      };

      const handleError = (event) => {
        const message = event?.message || event?.error?.message || 'CDP WebSocket error';
        const err = new Error(message);
        if (!settled) {
          settled = true;
          clearTimeout(connectTimer);
          this._failAllPending(err);
          reject(err);
        } else {
          this._failAllPending(err);
        }
        if (this.listenerCount('error') > 0) {
          this.emit('error', err);
        }
      };

      const handleClose = (event) => {
        this.closed = true;
        const reason = event?.reason ? ` (${event.reason})` : '';
        const err = new Error(`CDP WebSocket closed${reason}`);
        if (!settled) {
          settled = true;
          clearTimeout(connectTimer);
          this._failAllPending(err);
          reject(err);
        } else {
          this._failAllPending(err);
        }
        this.emit('close', event);
      };

      ws.addEventListener('open', handleOpen);
      ws.addEventListener('message', handleMessage);
      ws.addEventListener('error', handleError);
      ws.addEventListener('close', handleClose);
    });
  }

  send(method, params = {}, options = {}) {
    if (!this.isOpen) {
      return Promise.reject(new Error(`Cannot send "${method}": CDP connection is not open`));
    }
    const id = this.nextId++;
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs;
    const payload = { id, method, params };
    if (options.sessionId) {
      payload.sessionId = options.sessionId;
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`CDP request "${method}" (id=${id}) timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  close() {
    this.closed = true;
    this._failAllPending(new Error('CDP connection closed by client'));
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
    }
  }

  _failAllPending(err) {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(err);
    }
  }
}

module.exports = {
  DEFAULT_CONNECT_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  validateLoopbackWsUrl,
  CdpConnection,
};
