import type { RateLimitInfo } from '@harni/types';
import { t } from '../i18n/index.js';

/**
 * 判斷錯誤訊息或代碼是否屬於 API 頻率限制 (429 / TPM / RPM / Quota)
 */
export function isRateLimitError(errorMsg?: string, code?: string): boolean {
  if (code === 'RATE_LIMIT_ERROR') return true;
  if (!errorMsg || typeof errorMsg !== 'string') return false;
  const lower = errorMsg.toLowerCase();
  return (
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit') ||
    lower.includes('ratelimit') ||
    lower.includes('rate_limit') ||
    lower.includes('too many requests') ||
    lower.includes('quota exceeded') ||
    lower.includes('quotafailure') ||
    lower.includes('quota_exceeded') ||
    lower.includes('requests per minute') ||
    lower.includes('tokens per minute') ||
    lower.includes('requests per day') ||
    lower.includes('tpm 超標') ||
    lower.includes('rpm 超標') ||
    lower.includes('頻率限制') ||
    lower.includes('5 小時') ||
    lower.includes('5 hours') ||
    lower.includes('rolling window')
  );
}

/**
 * 解析客戶端接收到的頻率限制錯誤詳細資訊
 */
export function parseClientRateLimit(
  errorMsg: string,
  model?: string,
  provider?: string,
): RateLimitInfo & { formattedContent: string } {
  const targetModel = (model && model.trim()) || t('notifications.rateLimit.defaultModel');
  const targetProvider = (provider && provider.trim()) || t('notifications.rateLimit.defaultProvider');
  const lower = (errorMsg || '').toLowerCase();

  let limitType: RateLimitInfo['limitType'] = 'RATE_LIMIT';
  let limitTypeLabel = t('notifications.rateLimit.typeRateLimit');

  if (
    lower.includes('tokens per minute') ||
    lower.includes('tokensperminute') ||
    lower.includes('tpm')
  ) {
    limitType = 'TPM';
    limitTypeLabel = t('notifications.rateLimit.typeTpm');
  } else if (
    lower.includes('requests per minute') ||
    lower.includes('requestsperminute') ||
    lower.includes('rpm')
  ) {
    limitType = 'RPM';
    limitTypeLabel = t('notifications.rateLimit.typeRpm');
  } else if (
    lower.includes('requests per day') ||
    lower.includes('requestsperday') ||
    lower.includes('rpd') ||
    lower.includes('daily')
  ) {
    limitType = 'RPD';
    limitTypeLabel = t('notifications.rateLimit.typeRpd');
  } else if (
    lower.includes('5 小時') ||
    lower.includes('5 hours') ||
    lower.includes('5小時') ||
    lower.includes('rolling window')
  ) {
    limitType = 'QUOTA';
    limitTypeLabel = t('notifications.rateLimit.typeRollingQuota');
  } else if (
    lower.includes('quota') ||
    lower.includes('exhausted') ||
    lower.includes('配額')
  ) {
    limitType = 'QUOTA';
    limitTypeLabel = t('notifications.rateLimit.typeQuota');
  }

  // 提取重試時間 (Retry-After)
  let retryAfter: string | undefined;
  const retryMatches = [
    /retrydelay["':\s]+([0-9a-zA-Z.]+)/i,
    /retry-after["':\s]+([0-9a-zA-Z.]+)/i,
    /建議等待時間[：:\s]+([0-9a-zA-Z一-龥]+)/i,
    /wait\s+([0-9]+\s*(?:seconds?|secs?|s|minutes?|mins?|m))/i,
    /after\s+([0-9]+\s*(?:seconds?|secs?|s|minutes?|mins?|m))/i,
    /in\s+([0-9]+\s*(?:seconds?|secs?|s|minutes?|mins?|m))/i,
  ];

  for (const regex of retryMatches) {
    const match = errorMsg.match(regex);
    if (match && match[1]) {
      retryAfter = match[1].trim();
      break;
    }
  }

  let cleanDetails = errorMsg.replace(/\s+/g, ' ').trim();
  if (cleanDetails.length > 300) {
    cleanDetails = `${cleanDetails.slice(0, 300)}...`;
  }

  const retryText = retryAfter
    ? t('notifications.rateLimit.retryWithWait', { retryAfter })
    : t('notifications.rateLimit.retryLater');
  const waitValue = retryAfter
    ? `\`${retryAfter}\``
    : t('notifications.rateLimit.suggestedWaitFallback');

  const formattedContent = [
    t('notifications.rateLimit.heading'),
    ``,
    t('notifications.rateLimit.intro', { model: targetModel, provider: targetProvider }),
    t('notifications.rateLimit.limitTypeField', { limitTypeLabel }),
    t('notifications.rateLimit.suggestedWaitField', { waitValue }),
    t('notifications.rateLimit.detailsField', { details: cleanDetails }),
    ``,
    `---`,
    t('notifications.rateLimit.actionsHeading'),
    t('notifications.rateLimit.actionRetry', { retryText }),
    t('notifications.rateLimit.actionSwitchModel'),
    t('notifications.rateLimit.actionDisableSubagents'),
    t('notifications.rateLimit.actionCheckQuota'),
  ].join('\n');

  return {
    isRateLimit: true,
    limitType,
    model: targetModel,
    provider: targetProvider,
    retryAfter,
    details: cleanDetails,
    formattedContent,
  };
}
