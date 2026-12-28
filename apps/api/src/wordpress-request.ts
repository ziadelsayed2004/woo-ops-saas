import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { assertPublicStoreUrl } from '@woo-ops/connectors';
type RemoteBody = { status: number; body: unknown };
// Resolve once and pin the validated public address. Never follow redirects with a store credential.
export async function wordpressRequest(
  target: URL,
  token: string,
  requestBody: string | undefined,
  timeout: number,
  maxResponse: number,
): Promise<RemoteBody> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const addresses = await Promise.race([
      lookup(target.hostname, { all: true, order: 'verbatim' }),
      new Promise<never>((_, reject) =>
        controller.signal.addEventListener('abort', () => reject(new Error('BRIDGE_UNAVAILABLE')), {
          once: true,
        }),
      ),
    ]);
    await assertPublicStoreUrl(target, async () => addresses);
    const address =
      addresses.find((candidate) => candidate.family === 4) ??
      addresses.find((candidate) => /^[23][\da-f]{3}:/iu.test(candidate.address));
    if (!address || controller.signal.aborted) throw new Error('BRIDGE_UNAVAILABLE');

    return await new Promise<RemoteBody>((resolve, reject) => {
      const outgoing = httpsRequest(
        target,
        {
          agent: false,
          family: address.family,
          rejectUnauthorized: true,
          lookup: (_hostname, _options, callback) =>
            callback(null, address.address, address.family),
          signal: controller.signal,
          method: requestBody ? 'POST' : 'GET',
          headers: {
            accept: 'application/json',
            authorization: `Bearer ${token}`,
            ...(requestBody
              ? {
                  'content-type': 'application/json',
                  'content-length': Buffer.byteLength(requestBody),
                }
              : {}),
          },
        },
        (incoming) => {
          const status = incoming.statusCode ?? 500;
          if (!/^application\/json(?:[;\s]|$)/iu.test(incoming.headers['content-type'] ?? '')) {
            incoming.destroy();
            resolve({ status, body: null });
            return;
          }
          let size = 0;
          const chunks: Buffer[] = [];
          incoming.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxResponse) {
              incoming.destroy(new Error('BRIDGE_UNAVAILABLE'));
              return;
            }
            chunks.push(chunk);
          });
          incoming.on('error', reject);
          incoming.on('end', () => {
            try {
              resolve({
                status,
                body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown,
              });
            } catch {
              resolve({ status, body: null });
            }
          });
        },
      );
      outgoing.on('error', reject);
      outgoing.end(requestBody);
    });
  } finally {
    clearTimeout(timer);
  }
}
