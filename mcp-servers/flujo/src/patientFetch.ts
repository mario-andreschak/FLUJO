import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

export interface PatientAnswer { ok: boolean; status: number; text(): Promise<string> }
export type PatientFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<PatientAnswer>;

/**
 * One request to this FLUJO that waits for its answer as long as `signal` allows. Node's fetch stops waiting for an
 * answer after 5 minutes, and a wake, a long ask or a tool that asks the person answers only when it is done.
 */
export const patientFetch: PatientFetch = (url, init) => new Promise((resolve, reject) => {
  const target = new URL(url);
  const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
  const body = init.body === undefined ? undefined : Buffer.from(init.body, 'utf8');
  const request = send(target, {
    method: init.method,
    headers: { ...init.headers, ...(body ? { 'content-length': String(body.length) } : {}) },
    signal: init.signal,
  }, (response) => {
    const chunks: Buffer[] = [];
    response.on('data', (chunk: Buffer) => chunks.push(chunk));
    response.on('error', reject);
    response.on('end', () => {
      const status = response.statusCode ?? 0;
      const text = Buffer.concat(chunks).toString('utf8');
      resolve({ ok: status >= 200 && status < 300, status, text: async () => text });
    });
  });
  request.on('error', reject);
  request.end(body);
});
