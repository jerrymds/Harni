import * as dns from 'node:dns/promises';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import {
  isLocalHostname,
  isPrivateNetworkIp,
  isUnsafeMetadataHost,
  matchesSandboxAllowedDomain,
  normalizeSandboxTargetHost,
} from '@harni/types';

export interface SandboxNetworkProxyOptions {
  allowedDomains: readonly string[];
  allowLocalhost?: boolean;
  blockedLocalhostPorts?: readonly number[];
  transport: 'tcp' | 'unix';
  unixSocketPath?: string;
  connectTimeoutMs?: number;
  lookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  onBlocked?: (target: { host: string; port?: number; reason: string }) => void;
}

export interface SandboxNetworkProxyStats {
  allowedCount: number;
  blockedCount: number;
  blockedTargets: string[];
}

export interface StartedSandboxNetworkProxy {
  port?: number;
  socketPath?: string;
  proxyUrl?: string;
}

type TargetValidationResult =
  | { allowed: true; connectHost: string; port: number }
  | { allowed: false; reason: string };

const MAX_BLOCKED_TARGETS = 100;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;

/**
 * Self-contained CommonJS Node.js script executed inside Linux bubblewrap (`--unshare-net`).
 * Bridges a local loopback TCP proxy port to the host Unix-domain socket relay so tools
 * inside the isolated network namespace can only reach domains allowed by the host proxy.
 */
export function getUdsProxyBridgeScript(): string {
  return [
    "'use strict';",
    "const net = require('node:net');",
    "const { spawn } = require('node:child_process');",
    '',
    'const [sockPath, shell, ...shellArgs] = process.argv.slice(2);',
    'if (!sockPath || !shell) {',
    "  process.stderr.write('Harni OS Sandbox proxy bridge: missing socket or shell argument\\n');",
    '  process.exit(1);',
    '}',
    '',
    "const noProxy = process.env.HARNI_SANDBOX_NO_PROXY ?? '';",
    'const childEnv = { ...process.env };',
    'delete childEnv.HARNI_SANDBOX_NO_PROXY;',
    '',
    'const sockets = new Set();',
    'const server = net.createServer((client) => {',
    '  sockets.add(client);',
    '  const upstream = net.connect(sockPath);',
    '  sockets.add(upstream);',
    '  const cleanup = () => {',
    '    if (!client.destroyed) client.destroy();',
    '    if (!upstream.destroyed) upstream.destroy();',
    '  };',
    "  client.on('error', cleanup);",
    "  upstream.on('error', cleanup);",
    "  client.on('close', () => {",
    '    sockets.delete(client);',
    '    if (!upstream.destroyed) upstream.destroy();',
    '  });',
    "  upstream.on('close', () => {",
    '    sockets.delete(upstream);',
    '    if (!client.destroyed) client.destroy();',
    '  });',
    '  client.pipe(upstream);',
    '  upstream.pipe(client);',
    '});',
    '',
    'const closeServer = () => {',
    '  for (const s of sockets) {',
    '    try { s.destroy(); } catch {}',
    '  }',
    '  sockets.clear();',
    '  try { server.close(); } catch {}',
    '};',
    '',
    "server.on('error', (err) => {",
    "  process.stderr.write('Harni OS Sandbox proxy bridge error: ' + (err && err.message ? err.message : String(err)) + '\\n');",
    '  closeServer();',
    '  process.exit(1);',
    '});',
    '',
    "server.listen(0, '127.0.0.1', () => {",
    '  const addr = server.address();',
    "  if (!addr || typeof addr === 'string') {",
    '    closeServer();',
    '    process.exit(1);',
    '    return;',
    '  }',
    "  const proxyUrl = 'http://127.0.0.1:' + addr.port;",
    '  const env = {',
    '    ...childEnv,',
    '    HTTP_PROXY: proxyUrl,',
    '    HTTPS_PROXY: proxyUrl,',
    '    http_proxy: proxyUrl,',
    '    https_proxy: proxyUrl,',
    '    ALL_PROXY: proxyUrl,',
    '    all_proxy: proxyUrl,',
    '    NO_PROXY: noProxy,',
    '    no_proxy: noProxy,',
    '  };',
    "  const child = spawn(shell, shellArgs, { stdio: 'inherit', env });",
    "  const forwardSignal = (sig) => {",
    '    try { child.kill(sig); } catch {}',
    '  };',
    "  process.on('SIGTERM', () => forwardSignal('SIGTERM'));",
    "  process.on('SIGINT', () => forwardSignal('SIGINT'));",
    "  child.on('error', (err) => {",
    "    process.stderr.write('Harni OS Sandbox shell spawn error: ' + (err && err.message ? err.message : String(err)) + '\\n');",
    '    closeServer();',
    '    process.exit(1);',
    '  });',
    "  child.on('exit', (code, signal) => {",
    '    closeServer();',
    "    if (typeof code === 'number') {",
    '      process.exit(code);',
    '    } else if (signal) {',
    '      process.exit(128);',
    '    } else {',
    '      process.exit(1);',
    '    }',
    '  });',
    '});',
    '',
  ].join('\n');
}

function parseConnectAuthority(rawAuthority: string): { host: string; port: number } | null {
  const trimmed = rawAuthority.trim();
  if (!trimmed) return null;

  let host: string;
  let portStr: string;

  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx <= 1) return null;
    host = trimmed.slice(1, closeIdx);
    const rest = trimmed.slice(closeIdx + 1);
    if (!rest.startsWith(':')) return null;
    portStr = rest.slice(1);
  } else {
    const lastColon = trimmed.lastIndexOf(':');
    if (lastColon <= 0) return null;
    host = trimmed.slice(0, lastColon);
    portStr = trimmed.slice(lastColon + 1);
  }

  if (!/^\d{1,5}$/.test(portStr)) return null;
  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (!host) return null;
  return { host, port };
}

function formatTargetLabel(host: string, port?: number): string {
  const normalized = normalizeSandboxTargetHost(host) || host;
  const displayHost = normalized.includes(':') ? `[${normalized}]` : normalized;
  return port !== undefined ? `${displayHost}:${port}` : displayHost;
}

export class SandboxNetworkProxy {
  private readonly allowedDomains: readonly string[];
  private readonly allowLocalhost: boolean;
  private readonly blockedLocalhostPorts: readonly number[];
  private readonly transport: 'tcp' | 'unix';
  private readonly unixSocketPath?: string;
  private readonly connectTimeoutMs: number;
  private readonly lookup: (
    hostname: string,
  ) => Promise<Array<{ address: string; family: number }>>;
  private readonly onBlocked?: (target: {
    host: string;
    port?: number;
    reason: string;
  }) => void;

  private server: http.Server | null = null;
  private readonly activeSockets = new Set<net.Socket>();
  private allowedCount = 0;
  private blockedCount = 0;
  private readonly blockedTargets: string[] = [];
  private closed = false;
  private startedInfo: StartedSandboxNetworkProxy | null = null;

  constructor(options: SandboxNetworkProxyOptions) {
    if (options.transport === 'unix' && !options.unixSocketPath) {
      throw new Error('SandboxNetworkProxy requires unixSocketPath when transport is "unix".');
    }
    this.allowedDomains = options.allowedDomains;
    this.allowLocalhost = Boolean(options.allowLocalhost);
    this.blockedLocalhostPorts = options.blockedLocalhostPorts
      ? [...options.blockedLocalhostPorts]
      : [];
    this.transport = options.transport;
    this.unixSocketPath = options.unixSocketPath;
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.lookup =
      options.lookup ?? ((hostname: string) => dns.lookup(hostname, { all: true }));
    this.onBlocked = options.onBlocked;
  }

  private trackSocket(socket: net.Socket): void {
    this.activeSockets.add(socket);
    socket.once('close', () => {
      this.activeSockets.delete(socket);
    });
  }

  private recordBlocked(host: string, port: number | undefined, reason: string): void {
    this.blockedCount++;
    const label = formatTargetLabel(host, port);
    if (this.blockedTargets.length < MAX_BLOCKED_TARGETS) {
      this.blockedTargets.push(`${label} (${reason})`);
    }
    this.onBlocked?.({ host, port, reason });
  }

  public async resolveAndValidateTarget(
    host: string,
    port: number,
  ): Promise<TargetValidationResult> {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { allowed: false, reason: `Invalid port '${port}'` };
    }

    const normalizedHost = normalizeSandboxTargetHost(host);
    if (!normalizedHost) {
      return { allowed: false, reason: 'Empty target host' };
    }

    if (isUnsafeMetadataHost(normalizedHost)) {
      return {
        allowed: false,
        reason: 'Cloud metadata or link-local address blocked',
      };
    }

    if (
      isLocalHostname(normalizedHost) &&
      this.blockedLocalhostPorts.includes(port)
    ) {
      return {
        allowed: false,
        reason: `Loopback port ${port} is blocked by sandbox policy`,
      };
    }

    const domainAllowed = matchesSandboxAllowedDomain(
      normalizedHost,
      port,
      this.allowedDomains,
      {
        allowLocalhost: this.allowLocalhost,
        blockedLocalhostPorts: this.blockedLocalhostPorts,
      },
    );
    if (!domainAllowed) {
      return {
        allowed: false,
        reason: 'Target is not in the sandbox network allowlist',
      };
    }

    if (net.isIP(normalizedHost) !== 0) {
      return { allowed: true, connectHost: normalizedHost, port };
    }

    let resolved: Array<{ address: string; family: number }>;
    try {
      resolved = await this.lookup(normalizedHost);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return { allowed: false, reason: `DNS resolution failed: ${msg}` };
    }

    if (!Array.isArray(resolved) || resolved.length === 0) {
      return { allowed: false, reason: 'DNS resolution returned no addresses' };
    }

    const hostIsLocal = isLocalHostname(normalizedHost);
    for (const entry of resolved) {
      if (!entry?.address) {
        return { allowed: false, reason: 'DNS resolution returned an empty address' };
      }
      if (isUnsafeMetadataHost(entry.address)) {
        return {
          allowed: false,
          reason: `DNS rebinding to metadata/link-local address (${entry.address}) blocked`,
        };
      }
      if (isPrivateNetworkIp(entry.address)) {
        return {
          allowed: false,
          reason: `DNS rebinding to private network address (${entry.address}) blocked`,
        };
      }
      if (!this.allowLocalhost && !hostIsLocal && isLocalHostname(entry.address)) {
        return {
          allowed: false,
          reason: 'DNS rebinding to loopback address blocked',
        };
      }
      if (isLocalHostname(entry.address) && this.blockedLocalhostPorts.includes(port)) {
        return {
          allowed: false,
          reason: `DNS rebinding to blocked loopback port (${entry.address}:${port}) blocked`,
        };
      }
    }

    return { allowed: true, connectHost: resolved[0]!.address, port };
  }

  public async start(): Promise<StartedSandboxNetworkProxy> {
    if (this.startedInfo) {
      return this.startedInfo;
    }
    if (this.closed) {
      throw new Error('Cannot start a closed SandboxNetworkProxy.');
    }

    const server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });
    server.on('clientError', (_err, socket) => {
      if (!socket.destroyed) {
        socket.destroy();
      }
    });
    server.on('connection', (socket) => {
      this.trackSocket(socket);
      socket.on('error', () => {
        if (!socket.destroyed) {
          socket.destroy();
        }
      });
    });
    server.on('connect', (req, clientSocket, head) => {
      this.trackSocket(clientSocket as net.Socket);
      void this.handleConnectRequest(req, clientSocket as net.Socket, head);
    });

    this.server = server;

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);

      if (this.transport === 'unix') {
        server.listen(this.unixSocketPath!);
      } else {
        server.listen(0, '127.0.0.1');
      }
    });

    if (this.transport === 'unix') {
      const socketPath = this.unixSocketPath!;
      try {
        fs.chmodSync(socketPath, 0o600);
      } catch {
        // Ignore chmod errors on platforms/filesystems that do not support POSIX modes
      }
      this.startedInfo = { socketPath };
      return this.startedInfo;
    }

    const address = server.address();
    if (!address || typeof address === 'string') {
      await this.close();
      throw new Error('SandboxNetworkProxy failed to bind TCP port.');
    }
    this.startedInfo = {
      port: address.port,
      proxyUrl: `http://127.0.0.1:${address.port}`,
    };
    return this.startedInfo;
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    let upstreamReq: http.ClientRequest | null = null;
    req.on('error', () => {
      upstreamReq?.destroy();
    });
    res.on('error', () => {
      upstreamReq?.destroy();
    });
    res.on('close', () => {
      if (!res.writableEnded) {
        upstreamReq?.destroy();
      }
    });

    const rawUrl = req.url ?? '';
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      this.recordBlocked(rawUrl || '(invalid)', undefined, 'Invalid proxy URL');
      if (!res.destroyed && !res.writableEnded) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Blocked by Harni OS Sandbox network allowlist: invalid request URL.\n');
      }
      return;
    }

    if (parsed.protocol !== 'http:') {
      this.recordBlocked(parsed.hostname, undefined, `Unsupported proxy protocol '${parsed.protocol}'`);
      if (!res.destroyed && !res.writableEnded) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end(
          `Blocked by Harni OS Sandbox network allowlist: unsupported protocol '${parsed.protocol}'.\n`,
        );
      }
      return;
    }

    const port = parsed.port ? Number(parsed.port) : 80;
    const validation = await this.resolveAndValidateTarget(parsed.hostname, port);
    if (res.destroyed || res.writableEnded) {
      return;
    }
    if (!validation.allowed) {
      this.recordBlocked(parsed.hostname, port, validation.reason);
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end(`Blocked by Harni OS Sandbox network allowlist: ${validation.reason}\n`);
      return;
    }

    this.allowedCount++;

    const headers: http.OutgoingHttpHeaders = { ...req.headers };
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    headers.host = parsed.host;

    upstreamReq = http.request(
      {
        host: validation.connectHost,
        port: validation.port,
        method: req.method,
        path: `${parsed.pathname}${parsed.search}`,
        headers,
        timeout: this.connectTimeoutMs,
      },
      (upstreamRes) => {
        upstreamRes.on('error', () => {
          if (!res.destroyed) {
            res.destroy();
          }
        });
        if (res.destroyed || res.writableEnded) {
          upstreamRes.destroy();
          return;
        }
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );

    const activeUpstream = upstreamReq;
    activeUpstream.on('socket', (socket) => {
      this.trackSocket(socket);
    });

    activeUpstream.on('timeout', () => {
      activeUpstream.destroy(new Error('Upstream request timed out'));
    });

    activeUpstream.on('error', (err) => {
      if (res.destroyed || res.writableEnded) {
        return;
      }
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain' });
      }
      if (!res.writableEnded) {
        res.end(`Sandbox proxy upstream error: ${err.message}\n`);
      }
    });

    req.pipe(activeUpstream);
  }

  private async handleConnectRequest(
    req: http.IncomingMessage,
    clientSocket: net.Socket,
    head: Buffer,
  ): Promise<void> {
    let upstream: net.Socket | null = null;
    const teardown = () => {
      if (!clientSocket.destroyed) clientSocket.destroy();
      if (upstream && !upstream.destroyed) upstream.destroy();
    };
    clientSocket.on('error', teardown);
    clientSocket.on('close', () => {
      if (upstream && !upstream.destroyed) upstream.destroy();
    });

    const authority = req.url ?? '';
    const parsed = parseConnectAuthority(authority);
    if (!parsed) {
      this.recordBlocked(authority || '(invalid)', undefined, 'Invalid CONNECT authority');
      if (!clientSocket.destroyed) {
        clientSocket.end(
          'HTTP/1.1 400 Bad Request\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nInvalid CONNECT target.\n',
        );
      }
      return;
    }

    const validation = await this.resolveAndValidateTarget(parsed.host, parsed.port);
    if (clientSocket.destroyed) {
      return;
    }
    if (!validation.allowed) {
      this.recordBlocked(parsed.host, parsed.port, validation.reason);
      clientSocket.end(
        `HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nBlocked by Harni OS Sandbox network allowlist: ${validation.reason}\n`,
      );
      return;
    }

    this.allowedCount++;

    upstream = net.connect({
      host: validation.connectHost,
      port: validation.port,
    });
    const activeUpstream = upstream;
    this.trackSocket(activeUpstream);
    activeUpstream.setTimeout(this.connectTimeoutMs);

    let established = false;

    activeUpstream.once('connect', () => {
      established = true;
      activeUpstream.setTimeout(0);
      if (clientSocket.destroyed) {
        activeUpstream.destroy();
        return;
      }
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length > 0) {
        activeUpstream.write(head);
      }
      activeUpstream.pipe(clientSocket);
      clientSocket.pipe(activeUpstream);
    });

    activeUpstream.on('timeout', () => {
      if (!established && !clientSocket.destroyed) {
        clientSocket.end(
          'HTTP/1.1 504 Gateway Timeout\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nUpstream connection timed out.\n',
        );
      }
      teardown();
    });

    activeUpstream.on('error', (err) => {
      if (!established && !clientSocket.destroyed) {
        clientSocket.end(
          `HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nUpstream error: ${err.message}\n`,
        );
      }
      teardown();
    });

    activeUpstream.on('close', () => {
      if (!clientSocket.destroyed) clientSocket.destroy();
    });
  }

  public getStats(): SandboxNetworkProxyStats {
    return {
      allowedCount: this.allowedCount,
      blockedCount: this.blockedCount,
      blockedTargets: [...this.blockedTargets],
    };
  }

  public async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;

    for (const socket of this.activeSockets) {
      try {
        socket.destroy();
      } catch {
        // Ignore socket destroy errors
      }
    }
    this.activeSockets.clear();

    const server = this.server;
    this.server = null;
    if (server) {
      await new Promise<void>((resolve) => {
        try {
          server.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }

    if (this.transport === 'unix' && this.unixSocketPath) {
      try {
        fs.rmSync(this.unixSocketPath, { force: true });
      } catch {
        // Ignore unlink errors
      }
    }
  }
}
