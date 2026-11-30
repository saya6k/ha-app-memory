import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

/*
 * The MCP endpoint answers only Home Assistant. The add-on announces a secret
 * with its Supervisor discovery ({"url": ..., "token": ...}, Home Assistant
 * 2026.12+), and Home Assistant's MCP client sends it as
 * `Authorization: Bearer <token>` on every request. Any container on the
 * hassio network can reach port 8099, and the user id in `_meta` is only worth
 * trusting when the request comes from Home Assistant.
 */

/** Created once and kept across restarts, so Home Assistant's entry keeps working. */
export function loadOrCreateToken(path: string): string {
  try {
    const token = readFileSync(path, 'utf8').trim();
    if (token) return token;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const token = randomBytes(32).toString('base64url');
  writeFileSync(path, token, { mode: 0o600 });
  return token;
}

export function hasToken(authorization: string | undefined, token: string): boolean {
  const sent = Buffer.from(authorization ?? '');
  const expected = Buffer.from(`Bearer ${token}`);
  return sent.length === expected.length && timingSafeEqual(sent, expected);
}
