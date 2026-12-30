import * as http from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { stripLeadingChars } from '@harni/types';

function isWithinRoot(candidate: string, root: string): boolean {
  const normCandidate = process.platform === 'win32' ? candidate.toLowerCase() : candidate;
  const normRoot = process.platform === 'win32' ? root.toLowerCase() : root;
  const rootWithSep = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
  return normCandidate === normRoot || normCandidate.startsWith(rootWithSep);
}

/**
 * MIME type map for common static assets served by the desktop build.
 */
const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};

/**
 * Zero-dependency static file service for the packaged desktop build.
 *
 * Enabled by setting the `HARNI_STATIC_DIR` environment variable to the
 * built web frontend directory (e.g. apps/web/dist). Requests that do not
 * match any API route are served from that directory with an SPA fallback
 * to index.html.
 *
 * Security: all resolved paths are verified to stay inside the static root
 * to prevent path traversal attacks.
 */
export class StaticFileService {
  private root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
    if (!fs.existsSync(path.join(this.root, 'index.html'))) {
      console.warn(`[StaticFileService] index.html not found in static root: ${this.root}`);
    }
  }

  public isEnabled(): boolean {
    return fs.existsSync(path.join(this.root, 'index.html'));
  }

  private getRealRoot(): string {
    try {
      return fs.realpathSync(this.root);
    } catch {
      return this.root;
    }
  }

  private isRealPathWithinRoot(candidatePath: string, visited = new Set<string>(), depth = 0): boolean {
    if (depth > 40) return false;
    const realRoot = this.getRealRoot();
    const realRootWithSep = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
    let cursor = path.resolve(candidatePath);

    while (true) {
      if (cursor === realRoot) {
        return true;
      }
      if (!cursor.startsWith(realRootWithSep)) {
        return false;
      }
      let lstat: fs.Stats;
      try {
        lstat = fs.lstatSync(cursor);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          const parent = path.dirname(cursor);
          if (parent === cursor) {
            return isWithinRoot(candidatePath, realRoot);
          }
          cursor = parent;
          continue;
        }
        return false;
      }

      if (lstat.isSymbolicLink()) {
        if (visited.has(cursor)) return false;
        visited.add(cursor);
        try {
          const realTarget = fs.realpathSync(cursor);
          return isWithinRoot(realTarget, realRoot);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code !== 'ENOENT') return false;
          try {
            const rawLinkTarget = fs.readlinkSync(cursor);
            const safeParent = path.resolve(path.dirname(cursor));
            let realParent: string;
            if (safeParent === realRoot) {
              realParent = realRoot;
            } else {
              if (!safeParent.startsWith(realRootWithSep)) {
                return false;
              }
              realParent = fs.existsSync(safeParent) ? fs.realpathSync(safeParent) : safeParent;
            }
            const resolvedTarget = path.resolve(realParent, rawLinkTarget);
            if (!isWithinRoot(resolvedTarget, realRoot)) {
              return false;
            }
            return this.isRealPathWithinRoot(resolvedTarget, visited, depth + 1);
          } catch {
            return false;
          }
        }
      }

      try {
        const realTarget = fs.realpathSync(cursor);
        return isWithinRoot(realTarget, realRoot);
      } catch {
        return false;
      }
    }
  }

  /**
   * Resolve a request pathname to an absolute file path inside the root.
   * Returns null when the resolved path escapes the root (path traversal or symlink escape).
   */
  public resolveSafePath(pathname: string): string | null {
    // Strip query string and decode; reject null bytes.
    let clean = pathname.split('?')[0] ?? '';
    try {
      clean = decodeURIComponent(clean);
    } catch {
      return null;
    }
    if (clean.includes('\0')) {
      return null;
    }
    const normalizedSlashes = clean.replace(/\\/g, '/');
    const relativePart = stripLeadingChars(normalizedSlashes, '/');
    const resolved = path.resolve(this.root, relativePart);
    const rootWithSep = this.root.endsWith(path.sep) ? this.root : this.root + path.sep;
    if (
      (resolved !== this.root && !resolved.startsWith(rootWithSep)) ||
      !isWithinRoot(resolved, this.root)
    ) {
      return null;
    }
    if (!this.isRealPathWithinRoot(resolved)) {
      return null;
    }
    return resolved;
  }

  private sendFile(res: http.ServerResponse, filePath: string, status = 200): void {
    const rootWithSep = this.root.endsWith(path.sep) ? this.root : this.root + path.sep;
    const safePath = path.resolve(filePath);
    if (!safePath.startsWith(rootWithSep) || !isWithinRoot(safePath, this.root)) {
      sendJson(res, 403, { error: 'Forbidden' });
      return;
    }

    const realRoot = this.getRealRoot();
    const realRootWithSep = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
    let realFilePath: string;
    try {
      realFilePath = fs.realpathSync(safePath);
    } catch {
      sendJson(res, 500, { error: 'Internal Server Error' });
      return;
    }
    if (!realFilePath.startsWith(realRootWithSep) || !isWithinRoot(realFilePath, realRoot)) {
      sendJson(res, 403, { error: 'Forbidden' });
      return;
    }

    const ext = path.extname(realFilePath).toLowerCase();
    let data: Buffer;
    try {
      data = fs.readFileSync(realFilePath);
    } catch {
      sendJson(res, 500, { error: 'Internal Server Error' });
      return;
    }
    const headers: Record<string, string | number> = {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    };
    if (ext === '.html') {
      headers['X-Frame-Options'] = 'DENY';
      headers['Content-Security-Policy'] =
        "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net blob:; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; img-src 'self' data: blob: https: http:; font-src 'self' data: blob: https://cdn.jsdelivr.net; connect-src 'self' ws: wss: http://localhost:* http://127.0.0.1:* https://cdn.jsdelivr.net; frame-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";
    }
    res.writeHead(status, headers);
    res.end(data);
  }

  /**
   * Handle a request that no API route matched.
   * Returns true if a response was written.
   */
  public async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { error: 'Method Not Allowed' });
      return true;
    }

    const pathname = req.url || '/';
    const resolved = this.resolveSafePath(pathname);
    if (!resolved) {
      sendJson(res, 403, { error: 'Forbidden' });
      return true;
    }

    const rootWithSep = this.root.endsWith(path.sep) ? this.root : this.root + path.sep;
    let filePath = path.resolve(resolved);
    if (filePath === this.root) {
      filePath = path.resolve(this.root, 'index.html');
    }
    if (!filePath.startsWith(rootWithSep)) {
      sendJson(res, 403, { error: 'Forbidden' });
      return true;
    }

    let stat: fs.Stats | null = null;
    try {
      stat = await fs.promises.stat(filePath);
    } catch {
      stat = null;
    }

    if (stat?.isDirectory()) {
      const dirIndex = path.resolve(filePath, 'index.html');
      if (!dirIndex.startsWith(rootWithSep) || !this.isRealPathWithinRoot(dirIndex)) {
        sendJson(res, 403, { error: 'Forbidden' });
        return true;
      }
      filePath = dirIndex;
      try {
        stat = await fs.promises.stat(filePath);
      } catch {
        stat = null;
      }
    }

    if (!stat) {
      // SPA fallback: unknown non-asset paths serve index.html
      const ext = path.extname(pathname).toLowerCase();
      if (ext && ext !== '.html') {
        sendJson(res, 404, { error: 'Not Found' });
        return true;
      }
      const indexPath = path.resolve(this.root, 'index.html');
      if (
        !indexPath.startsWith(rootWithSep) ||
        !this.isRealPathWithinRoot(indexPath) ||
        !fs.existsSync(indexPath)
      ) {
        sendJson(res, 404, { error: 'Not Found' });
        return true;
      }
      this.sendFile(res, indexPath);
      return true;
    }

    this.sendFile(res, filePath);
    return true;
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
