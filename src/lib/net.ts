import type { UiLanguage } from '../types';

export function isNetworkFetchError(err: unknown): boolean {
  if (!(err instanceof TypeError)) return false;
  return /failed to fetch|networkerror|load failed/i.test(err.message);
}

export function friendlyFetchError(err: unknown, lang: UiLanguage, fallback: string): string {
  if (isNetworkFetchError(err)) {
    return lang === 'ar'
      ? 'تعذّر الاتصال بخادم التطبيق مؤقتاً (ربما كان التطبيق نائماً أو انقطع الاتصال). انتظر ثوانٍ ثم أعد المحاولة أو اضغط Ctrl+Shift+R لتحديث الصفحة.'
      : 'Could not reach the app server right now (it may have been waking up or the connection dropped). Wait a second and retry, or press Ctrl+Shift+R to refresh.';
  }
  return err instanceof Error && err.message ? err.message : fallback;
}

export async function fetchWithRetry(
  input: RequestInfo | URL,
  init?: RequestInit,
  retries = 1,
): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fetch(input, init);
    } catch (err) {
      lastErr = err;
      if (!isNetworkFetchError(err) || attempt === retries) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
  }
  throw lastErr;
}
