import type * as http from 'node:http';
import type { AppLocale } from '@harni/types';
import type { ReadBodyOptions } from '../types/server.js';
import { st } from '../i18n/index.js';
import { isAllowedOrigin } from './security.js';

/** Default maximum request body size (10MB) to protect against DoS / OOM attacks */
export const DEFAULT_MAX_BODY_SIZE = 10 * 1024 * 1024;

const DANGEROUS_FORM_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Error thrown when incoming request body exceeds the maximum permitted size */
export class PayloadTooLargeError extends Error {
  readonly statusCode = 413;
  readonly code = 'PAYLOAD_TOO_LARGE';
  constructor(message = 'Payload Too Large: Request body exceeds maximum allowed size') {
    super(message);
    this.name = 'PayloadTooLargeError';
  }
}

/** Error thrown when a JSON endpoint receives a non-JSON Content-Type */
export class UnsupportedMediaTypeError extends Error {
  readonly statusCode = 415;
  readonly code = 'UNSUPPORTED_MEDIA_TYPE';
  constructor(message = 'Unsupported Media Type: Expected application/json') {
    super(message);
    this.name = 'UnsupportedMediaTypeError';
  }
}

function isJsonContentTypeHeader(rawContentType: string): boolean {
  const mediaType = rawContentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return mediaType === 'application/json' || mediaType.endsWith('+json');
}

export function setCorsHeaders(
  res: http.ServerResponse,
  req?: http.IncomingMessage,
  options?: { isLoopbackBinding?: boolean },
): void {
  const origin = req?.headers.origin;
  if (origin && isAllowedOrigin(origin, req?.headers.host, options)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, X-Auth-Token, X-Provider-Api-Key, X-Harni-Locale, Accept-Language');
}

export function sendJsonResponse(
  res: http.ServerResponse,
  statusCode: number,
  data: unknown,
  contentType = 'application/json',
): void {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(statusCode, { 'Content-Type': contentType });
  res.end(typeof data === 'string' ? data : JSON.stringify(data));
}

export function sendJsonError(
  res: http.ServerResponse,
  err: unknown,
  defaultStatusCode = 500,
  extraPayload?: Record<string, unknown>,
  locale?: AppLocale,
): void {
  if (res.headersSent || res.writableEnded) {
    return;
  }
  const errRecord =
    typeof err === 'object' && err !== null ? (err as { statusCode?: unknown; code?: unknown }) : undefined;
  const statusCode =
    typeof errRecord?.statusCode === 'number' ? errRecord.statusCode : defaultStatusCode;
  const errorCode =
    typeof errRecord?.code === 'string' ? errRecord.code : undefined;
  const isServerError = statusCode >= 500;
  if (isServerError) {
    console.error('[HTTP Error]', err);
  }
  const safeInternalMessage = locale ? st(locale, 'http.internalServerError') : 'Internal Server Error';
  const errorMsg =
    err instanceof PayloadTooLargeError
      ? locale
        ? st(locale, 'http.payloadTooLarge')
        : 'Payload Too Large'
      : err instanceof UnsupportedMediaTypeError
        ? locale
          ? st(locale, 'http.unsupportedMediaType')
          : 'Unsupported Media Type'
        : err instanceof Error && err.name === 'UnsafeBaseUrlError'
          ? 'Unsafe baseURL is not allowed'
          : err instanceof Error && err.name === 'WorkspaceAuthorizationError'
            ? err.message.toLowerCase().includes('filesystem root')
              ? 'Access denied: filesystem root is not allowed as a workspace root'
              : 'Forbidden: workspace path is not allowed'
            : errorCode === 'LOCAL_ONLY_MODE_BLOCKED'
            ? 'Blocked by Local-Only Mode'
            : statusCode === 400
              ? 'Bad Request'
              : statusCode === 401
                ? 'Unauthorized'
                : statusCode === 403
                  ? 'Forbidden'
                  : statusCode === 404
                    ? locale
                      ? st(locale, 'http.notFound')
                      : 'Not Found'
                    : safeInternalMessage;

  const safeExtraPayload =
    extraPayload && 'message' in extraPayload
      ? { ...extraPayload, message: errorMsg }
      : extraPayload;

  if (statusCode === 413) {
    res.setHeader('Connection', 'close');
  }

  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      error: errorMsg,
      ...(errorCode ? { code: errorCode } : {}),
      ...(safeExtraPayload || {}),
    }),
  );

  if (statusCode === 413) {
    res.on('finish', () => {
      try {
        res.destroy();
      } catch {}
    });
  }
}

export function readRequestBody(
  req: http.IncomingMessage,
  options?: ReadBodyOptions,
): Promise<Record<string, string>> {
  const maxBytes = options?.maxBodySize ?? DEFAULT_MAX_BODY_SIZE;

  // Early check via Content-Length header if present
  const contentLengthHeader = req.headers['content-length'];
  if (contentLengthHeader) {
    const contentLength = parseInt(contentLengthHeader, 10);
    if (!isNaN(contentLength) && contentLength > maxBytes) {
      req.pause();
      req.resume(); // Discard incoming stream without buffering
      return Promise.reject(new PayloadTooLargeError());
    }
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let receivedBytes = 0;
    let limitExceeded = false;

    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.on('error', () => {});
    };

    const onData = (chunk: Buffer | string) => {
      if (limitExceeded) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      receivedBytes += buf.length;
      if (receivedBytes > maxBytes) {
        limitExceeded = true;
        cleanup();
        req.pause();
        req.resume(); // Discard further incoming data without buffering to prevent DoS/OOM
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      if (limitExceeded) return;
      cleanup();
      const body = Buffer.concat(chunks).toString('utf8');
      if (!body.trim()) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(body);
        resolve(parsed);
      } catch {
        const params = new URLSearchParams(body);
        const res: Record<string, string> = Object.create(null) as Record<string, string>;
        for (const [k, v] of params.entries()) {
          if (DANGEROUS_FORM_KEYS.has(k)) continue;
          res[k] = v;
        }
        resolve(res);
      }
    };

    const onError = (err: Error) => {
      if (limitExceeded) return;
      cleanup();
      reject(err);
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}

export function readRawBody(
  req: http.IncomingMessage,
  options?: ReadBodyOptions,
): Promise<{ rawBody: Buffer; contentType: string }> {
  const maxBytes = options?.maxBodySize ?? DEFAULT_MAX_BODY_SIZE;

  // Early check via Content-Length header if present
  const contentLengthHeader = req.headers['content-length'];
  if (contentLengthHeader) {
    const contentLength = parseInt(contentLengthHeader, 10);
    if (!isNaN(contentLength) && contentLength > maxBytes) {
      req.pause();
      req.resume(); // Discard incoming stream without buffering
      return Promise.reject(new PayloadTooLargeError());
    }
  }

  const rawContentType = req.headers['content-type'];
  const contentType = typeof rawContentType === 'string' ? rawContentType.trim() : '';

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let receivedBytes = 0;
    let limitExceeded = false;

    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.on('error', () => {});
    };

    const onData = (chunk: Buffer | string) => {
      if (limitExceeded) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      receivedBytes += buf.length;
      if (receivedBytes > maxBytes) {
        limitExceeded = true;
        cleanup();
        req.pause();
        req.resume(); // Discard further incoming data without buffering to prevent DoS/OOM
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      if (limitExceeded) return;
      cleanup();
      resolve({
        rawBody: Buffer.concat(chunks),
        contentType,
      });
    };

    const onError = (err: Error) => {
      if (limitExceeded) return;
      cleanup();
      reject(err);
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}

export function readJsonBody<T = unknown>(
  req: http.IncomingMessage,
  options?: ReadBodyOptions,
): Promise<T> {
  const maxBytes = options?.maxBodySize ?? DEFAULT_MAX_BODY_SIZE;

  // Early check via Content-Length header if present
  const contentLengthHeader = req.headers['content-length'];
  if (contentLengthHeader) {
    const contentLength = parseInt(contentLengthHeader, 10);
    if (!isNaN(contentLength) && contentLength > maxBytes) {
      req.pause();
      req.resume(); // Discard incoming stream without buffering
      return Promise.reject(new PayloadTooLargeError());
    }
  }

  const rawContentType = req.headers['content-type'];
  const contentTypeStr =
    typeof rawContentType === 'string' ? rawContentType.trim() : '';
  if (contentTypeStr && !isJsonContentTypeHeader(contentTypeStr)) {
    req.pause();
    req.resume();
    return Promise.reject(new UnsupportedMediaTypeError());
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let receivedBytes = 0;
    let limitExceeded = false;

    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.on('error', () => {});
    };

    const onData = (chunk: Buffer | string) => {
      if (limitExceeded) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      receivedBytes += buf.length;
      if (receivedBytes > maxBytes) {
        limitExceeded = true;
        cleanup();
        req.pause();
        req.resume(); // Discard further incoming data without buffering to prevent DoS/OOM
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      if (limitExceeded) return;
      cleanup();
      const body = Buffer.concat(chunks).toString('utf8');
      if (!body.trim()) {
        resolve({} as T);
        return;
      }
      if (!contentTypeStr) {
        reject(new UnsupportedMediaTypeError());
        return;
      }
      try {
        resolve(JSON.parse(body) as T);
      } catch (err) {
        reject(err);
      }
    };

    const onError = (err: Error) => {
      if (limitExceeded) return;
      cleanup();
      reject(err);
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}
