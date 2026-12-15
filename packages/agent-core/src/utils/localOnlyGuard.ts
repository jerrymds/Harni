import { isLocalHostname, isLocalProviderConfig, isLocalUrl } from '@harni/types';

export { isLocalHostname, isLocalProviderConfig, isLocalUrl };

/**
 * Error thrown when Local-Only Mode blocks a request targeting a non-local endpoint.
 */
export class LocalOnlyModeError extends Error {
  public readonly provider: string;
  public readonly baseURL?: string;
  public readonly purpose: string;

  constructor(params: {
    provider: string;
    baseURL?: string;
    purpose?: string;
    message?: string;
  }) {
    const purpose = params.purpose || 'LLM request';
    const targetDesc = params.baseURL
      ? `provider "${params.provider}" (${params.baseURL})`
      : `provider "${params.provider}"`;
    const msg =
      params.message ||
      `Local-Only Mode blocked ${purpose} using non-local ${targetDesc}. Configure a local endpoint (Ollama, LM Studio, vLLM, or localhost/127.0.0.1) or disable Local-Only Mode.`;
    super(msg);
    this.name = 'LocalOnlyModeError';
    this.provider = params.provider;
    this.baseURL = params.baseURL;
    this.purpose = purpose;
  }
}

/**
 * Asserts that the target provider/baseURL is allowed when Local-Only Mode is active.
 */
export function assertLocalOnlyAllowed(params: {
  localOnlyMode?: boolean;
  provider: string;
  baseURL?: string;
  purpose?: string;
}): void {
  if (!params.localOnlyMode) {
    return;
  }
  if (!isLocalProviderConfig(params.provider, params.baseURL)) {
    throw new LocalOnlyModeError({
      provider: params.provider,
      baseURL: params.baseURL,
      purpose: params.purpose,
    });
  }
}
