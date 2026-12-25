/**
 * Full-duplex multimodal streaming session for Qwen4 (self-hosted vLLM) and OpenRouter.
 *
 * Replaces stop-and-wait single-turn calls with:
 * - Diff-gated continuous screen/camera frame ingestion (zero vision tokens on unchanged frames).
 * - Append-only KV-cache-friendly history with bounded live images and OpenRouter `cache_control: ephemeral`.
 * - Real-time SSE streaming of text deltas, parallel tool_call deltas, and audio deltas.
 * - Instant barge-in interruption (`interrupt()`) and mid-turn live steering (`steer()`), discarding late chunks.
 *
 * Shared across flujo-avatar (Savia / Nuplex persona avatar), FLUJO, O, and Velita.
 */

import { createHash } from 'node:crypto';

const OPENROUTER_ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';

export function frameFingerprint(dataBase64) {
  if (typeof dataBase64 !== 'string' || !dataBase64) return '';
  return createHash('sha256').update(dataBase64).digest('hex').slice(0, 20);
}

/** Keeps at most `maxLiveImages` recent image frames in full while preserving prefix stability. */
export function compactMultimodalHistory(messages, maxLiveImages = 3) {
  let seen = 0;
  const out = new Array(messages.length);
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role === 'user' && Array.isArray(msg.content) && msg.content.some(p => p.type === 'image_url')) {
      seen++;
      if (seen > maxLiveImages) {
        out[i] = {
          ...msg,
          content: msg.content.map(p => (p.type === 'image_url' ? { type: 'text', text: '[earlier frame]' } : p)),
        };
        continue;
      }
    }
    out[i] = msg;
  }
  return out;
}

/** Adds OpenRouter `cache_control: ephemeral` breakpoints on the stable system prompt and prior user anchor. */
export function applyOpenRouterCacheHints(messages) {
  return messages.map((msg, idx) => {
    const isSystem = idx === 0 && msg.role === 'system';
    const isAnchor = messages.length >= 3 && idx === messages.length - 2 && msg.role === 'user';
    if (!isSystem && !isAnchor) return msg;
    if (typeof msg.content === 'string') {
      return { ...msg, content: [{ type: 'text', text: msg.content, cache_control: { type: 'ephemeral' } }] };
    }
    if (Array.isArray(msg.content) && msg.content.length > 0) {
      return {
        ...msg,
        content: msg.content.map((part, pIdx) =>
          pIdx === msg.content.length - 1 ? { ...part, cache_control: { type: 'ephemeral' } } : part,
        ),
      };
    }
    return msg;
  });
}

async function consumeSse(body, { signal, onEvent }) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let text = '';
  let usage = null;
  let finishReason = null;
  const toolCalls = new Map();

  try {
    for (;;) {
      if (signal?.aborted) throw new Error('duplex_interrupted');
      const { value, done } = await reader.read();
      if (done) break;
      if (signal?.aborted) throw new Error('duplex_interrupted');
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const raw of lines) {
        const line = raw.trim();
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        let chunk;
        try { chunk = JSON.parse(data); } catch { continue; }
        if (chunk.usage) usage = chunk.usage;
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason) finishReason = choice.finish_reason;
        const delta = choice.delta;
        if (!delta) continue;
        if (typeof delta.content === 'string' && delta.content) {
          text += delta.content;
          onEvent?.({ type: 'text', delta: delta.content, text });
        }
        if (delta.audio?.data) {
          onEvent?.({ type: 'audio', data: delta.audio.data, transcript: delta.audio.transcript ?? '' });
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            const entry = toolCalls.get(idx) ?? { id: tc.id || `call_${idx}`, type: 'function', function: { name: '', arguments: '' } };
            if (tc.id) entry.id = tc.id;
            if (tc.function?.name) entry.function.name += tc.function.name;
            if (tc.function?.arguments) entry.function.arguments += tc.function.arguments;
            toolCalls.set(idx, entry);
            onEvent?.({ type: 'tool_delta', index: idx, name: entry.function.name, argumentsDelta: tc.function?.arguments ?? '' });
          }
        }
      }
    }
  } finally {
    try { await reader.cancel(); } catch { /* already closed */ }
    reader.releaseLock();
  }

  const orderedTools = [...toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
  return { text, toolCalls: orderedTools, usage, finishReason };
}

export class DuplexMultimodalSession {
  /**
   * @param {object} config
   * @param {string} config.systemPrompt
   * @param {{ baseUrl: string, model: string, apiKey?: string }} [config.qwen]
   * @param {{ apiKey: string, model: string, referer?: string, title?: string }} [config.openrouter]
   * @param {boolean} [config.preferQwen=true]
   * @param {number} [config.maxLiveImages=3]
   * @param {number} [config.minFrameIntervalMs=400]
   * @param {typeof fetch} [config.fetchImpl=fetch]
   * @param {() => number} [config.now=Date.now]
   */
  constructor(config) {
    this.systemPrompt = String(config.systemPrompt ?? '');
    this.qwen = config.qwen ?? null;
    this.openrouter = config.openrouter ?? null;
    this.preferQwen = config.preferQwen !== false;
    this.maxLiveImages = Math.max(1, Number(config.maxLiveImages ?? 3));
    this.minFrameIntervalMs = Math.max(50, Number(config.minFrameIntervalMs ?? 400));
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.now = config.now ?? Date.now;

    this.messages = this.systemPrompt ? [{ role: 'system', content: this.systemPrompt }] : [];
    this.steeringQueue = [];
    this.activeController = null;
    this.lastFrame = null;
    this.lastFrameAt = 0;
    this.lastFrameFp = '';
    this.deliveredFrameFp = '';
  }

  /** Ingests a live screen/camera frame; ignores static duplicates and throttles rate. */
  pushFrame({ dataBase64, mimeType = 'image/webp', fingerprint }) {
    const t = this.now();
    if (this.lastFrameAt && t - this.lastFrameAt < this.minFrameIntervalMs) return false;
    const fp = fingerprint || frameFingerprint(dataBase64);
    if (!fp || fp === this.lastFrameFp) return false;
    this.lastFrame = { dataBase64, mimeType, fingerprint: fp, at: t };
    this.lastFrameAt = t;
    this.lastFrameFp = fp;
    return true;
  }

  /** Queues mid-action steering so the next (or interrupted) turn adjusts immediately. */
  steer(instruction) {
    const clean = String(instruction ?? '').trim();
    if (!clean) return false;
    this.steeringQueue.push(clean);
    return true;
  }

  /** Instant full-duplex barge-in: aborts any in-flight stream immediately. */
  interrupt() {
    if (!this.activeController) return false;
    this.activeController.abort();
    this.activeController = null;
    return true;
  }

  /** Runs one streamed multimodal turn over Qwen4 (preferred when configured) or OpenRouter. */
  async streamTurn({ text, audio, tools, maxTokens, onEvent, signal } = {}) {
    if (this.activeController) this.activeController.abort();
    const turnController = new AbortController();
    this.activeController = turnController;
    const combinedSignal = signal ? AbortSignal.any([signal, turnController.signal]) : turnController.signal;

    const parts = [];
    const steers = this.steeringQueue.splice(0, this.steeringQueue.length);
    const fullText = [text, ...steers.map(s => `[live steer] ${s}`)].filter(Boolean).join('\n');
    if (fullText) parts.push({ type: 'text', text: fullText });
    if (audio?.data) {
      parts.push({ type: 'input_audio', input_audio: { data: audio.data, format: audio.format || 'wav' } });
    }
    if (this.lastFrame && this.lastFrame.fingerprint !== this.deliveredFrameFp) {
      this.deliveredFrameFp = this.lastFrame.fingerprint;
      parts.push({
        type: 'image_url',
        image_url: { url: `data:${this.lastFrame.mimeType};base64,${this.lastFrame.dataBase64}` },
      });
    }
    if (!parts.length) throw new Error('duplex_empty_turn');

    const userMessage = { role: 'user', content: parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts };
    const candidateMessages = compactMultimodalHistory([...this.messages, userMessage], this.maxLiveImages);

    try {
      let result;
      let backend;
      const canQwen = Boolean(this.qwen?.baseUrl && this.preferQwen);
      if (canQwen) {
        try {
          result = await this._callQwen(candidateMessages, { tools, maxTokens, onEvent, signal: combinedSignal });
          backend = 'qwen';
        } catch (err) {
          if (combinedSignal.aborted || !this.openrouter?.apiKey) throw err;
        }
      }
      if (!result) {
        if (!this.openrouter?.apiKey) throw new Error('no_duplex_backend_configured');
        result = await this._callOpenRouter(candidateMessages, { tools, maxTokens, onEvent, signal: combinedSignal });
        backend = 'openrouter';
      }
      if (combinedSignal.aborted) throw new Error('duplex_interrupted');
      // Only completed, uninterrupted turns commit to qualified history.
      this.messages.push(userMessage);
      this.messages.push({
        role: 'assistant',
        content: result.text || null,
        ...(result.toolCalls.length ? { tool_calls: result.toolCalls } : {}),
      });
      onEvent?.({ type: 'done', backend, ...result });
      return { backend, ...result };
    } finally {
      if (this.activeController === turnController) this.activeController = null;
    }
  }

  async _callQwen(messages, { tools, maxTokens, onEvent, signal }) {
    const url = `${this.qwen.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.qwen.apiKey ? { Authorization: `Bearer ${this.qwen.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: this.qwen.model || 'qwen4',
        messages,
        ...(tools?.length ? { tools } : {}),
        ...(maxTokens ? { max_tokens: maxTokens } : {}),
        stream: true,
        stream_options: { include_usage: true },
        chat_template_kwargs: { enable_thinking: false },
      }),
      signal,
    });
    if (!res.ok || !res.body) throw new Error(`qwen_stream_http_${res.status}`);
    return consumeSse(res.body, { signal, onEvent });
  }

  async _callOpenRouter(messages, { tools, maxTokens, onEvent, signal }) {
    const res = await this.fetchImpl(OPENROUTER_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.openrouter.apiKey}`,
        'Content-Type': 'application/json',
        ...(this.openrouter.referer ? { 'HTTP-Referer': this.openrouter.referer } : {}),
        'X-OpenRouter-Title': this.openrouter.title || 'Flujo Avatar Duplex',
      },
      body: JSON.stringify({
        model: this.openrouter.model || 'qwen/qwen4-35b-a3b',
        messages: applyOpenRouterCacheHints(messages),
        ...(tools?.length ? { tools } : {}),
        ...(maxTokens ? { max_tokens: maxTokens } : {}),
        stream: true,
        stream_options: { include_usage: true },
        usage: { include: true },
      }),
      signal,
    });
    if (!res.ok || !res.body) throw new Error(`openrouter_stream_http_${res.status}`);
    return consumeSse(res.body, { signal, onEvent });
  }
}
