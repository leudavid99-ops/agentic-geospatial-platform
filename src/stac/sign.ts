const SIGN = 'https://planetarycomputer.microsoft.com/api/sas/v1/sign?href=';
const cache = new Map<string, { href: string; expires: number }>();

/** Planetary Computer files need a short-lived token. It is free and needs no account. */
export async function signUrl(url: string): Promise<{ href: string; expires: number }> {
  const hit = cache.get(url);
  if (hit && hit.expires > Date.now()) return hit;
  const response = await fetch(SIGN + encodeURIComponent(url));
  if (!response.ok) {
    throw new Error(
      response.status === 429
        ? 'Planetary Computer is limiting requests. Wait a minute and try again.'
        : `Planetary Computer did not sign the file (HTTP ${response.status}).`,
    );
  }
  const body = (await response.json()) as { href: string; 'msft:expiry'?: string };
  const expiry = Date.parse(body['msft:expiry'] ?? '') || Date.now() + 30 * 60_000;
  const signed = { href: body.href, expires: expiry - 2 * 60_000 };
  cache.set(url, signed);
  return signed;
}
export const needsSigning = (url: string) => /^https:\/\/[a-z0-9]+\.blob\.core\.windows\.net\//.test(url);
