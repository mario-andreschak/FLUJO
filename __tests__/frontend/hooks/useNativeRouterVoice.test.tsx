import { act, renderHook, waitFor } from '@testing-library/react';
import { useNativeRouterVoice } from '@/vendor/avatar/client/useNativeRouterVoice';
import type { NativeVoiceTransport } from '@/vendor/avatar/client/nativeVoiceTransport';
import { NativeRouterPlayback } from '@/vendor/avatar/client/nativeRouterPlayback';

jest.mock('@/vendor/avatar/client/nativeRouterPlayback', () => {
  const actual = jest.requireActual('@/vendor/avatar/client/nativeRouterPlayback');
  return { ...actual, NativeRouterPlayback: jest.fn(() => ({
    queuedSamples: 0,
    analyser: { fftSize: 32, getFloatTimeDomainData: jest.fn((data: Float32Array) => data.fill(.1)) },
    resume: async () => true,
    close: async () => {},
    cancel: jest.fn(),
  })) };
});

class AudioNode {
  gain = { value: 0 };
  port: { onmessage: ((event: { data: Float32Array }) => void) | null } = { onmessage: null };
  connect() { return this; }
  disconnect() {}
}
const loadedWorklets: string[] = [];
class AudioContextStub {
  sampleRate = 24000;
  destination = new AudioNode();
  audioWorklet = { addModule: async (url: string) => { loadedWorklets.push(url); } };
  resume = async () => {};
  close = async () => {};
  createGain = () => new AudioNode();
  createMediaStreamSource = () => new AudioNode();
}

describe('spoken work handoff', () => {
  let capture: AudioNode;
  let fetchMock: jest.Mock;
  let animation: FrameRequestCallback;
  const restore: Array<() => void> = [];
  const replace = (owner: object, key: string, value: unknown) => {
    const previous = Object.getOwnPropertyDescriptor(owner, key);
    Object.defineProperty(owner, key, { configurable: true, writable: true, value });
    restore.push(() => { if (previous) Object.defineProperty(owner, key, previous); else Reflect.deleteProperty(owner, key); });
  };
  const recording = () => {
    for (let i = 0; i < 3; i++) capture.port.onmessage?.({ data: new Float32Array(4800).fill(.08) });
    for (let i = 0; i < 5; i++) capture.port.onmessage?.({ data: new Float32Array(4800) });
  };
  const response = (text: string) => ({ ok: true, json: async () => ({ text }), body: { cancel: async () => {} } });
  beforeEach(() => {
    window.sessionStorage.clear(); loadedWorklets.length = 0;
    replace(globalThis, 'AudioContext', AudioContextStub);
    replace(globalThis, 'AudioWorkletNode', jest.fn(() => { capture = new AudioNode(); return capture; }));
    replace(navigator, 'mediaDevices', { getUserMedia: async () => ({ getTracks: () => [{ stop: jest.fn() }], getAudioTracks: () => [] }) });
    replace(window, 'requestAnimationFrame', (callback: FrameRequestCallback) => { animation = callback; return 1; });
    replace(window, 'cancelAnimationFrame', () => {});
    if (!AbortSignal.any) replace(AbortSignal, 'any', (signals: AbortSignal[]) => {
      const controller = new AbortController();
      for (const signal of signals) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener('abort', () => controller.abort(), { once: true });
      }
      return controller.signal;
    });
    if (!AbortSignal.timeout) replace(AbortSignal, 'timeout', () => new AbortController().signal);
    fetchMock = jest.fn(async () => response('Make a flow.'));
    replace(globalThis, 'fetch', fetchMock);
  });
  afterEach(() => { restore.splice(0).reverse().forEach(reset => reset()); });

  it('delivers recognized work once without generating an extra avatar acknowledgement', async () => {
    const observed = jest.fn(), transcript = jest.fn();
    const { result, unmount } = renderHook(() => useNativeRouterVoice({ avatar: 'moss', locale: 'en', workInput: true, backgroundAsr: true, onTranscript: transcript, onObservedTranscript: observed }));
    await act(() => result.current.connect(true));
    act(recording);
    await waitFor(() => expect(observed).toHaveBeenCalledTimes(1));
    expect(observed.mock.calls[0][1]).toBe('Make a flow.');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/avatar/native-reset', '/api/avatar/native-input']);
    expect(transcript).not.toHaveBeenCalled();
    unmount();
  });

  it('joins words nobody has taken up yet with what is said next, and drops the queued old narration', async () => {
    let release!: (value: ReturnType<typeof response>) => void;
    fetchMock.mockImplementation(async (url: string) => url.endsWith('native-input') ? response('And then test it.') : response(''));
    fetchMock.mockImplementationOnce(async () => response(''));
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const observed = jest.fn();
    const { result, unmount } = renderHook(() => useNativeRouterVoice({ avatar: 'moss', locale: 'en', workInput: true, onTranscript: jest.fn(), onObservedTranscript: observed }));
    await act(() => result.current.connect(true));
    act(recording);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    act(() => { result.current.sendTaskResult('old-result', result.current.getSessionOwner()!); recording(); });
    await act(async () => { release(response('Make a flow.')); });
    await waitFor(() => expect(observed).toHaveBeenCalledTimes(1));
    expect(observed.mock.calls[0][1]).toBe('Make a flow. And then test it.');
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith('native-result'))).toBe(false);
    unmount();
  });
  const speak = (seconds: number, level = .08) => { for (let i = 0; i < seconds * 5; i++) capture.port.onmessage?.({ data: new Float32Array(4800).fill(level) }); };
  const silence = () => { for (let i = 0; i < 5; i++) capture.port.onmessage?.({ data: new Float32Array(4800) }); };
  const sent = (endpoint: string) => fetchMock.mock.calls.filter(([url]) => url.endsWith(endpoint)).map(([, init]) => JSON.parse(init.body));

  it('gives the work AI one message for three minutes of speech, although a part is not recognized at first', async () => {
    let part = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (!url.endsWith('native-input')) return response('');
      if (++part === 2) throw new TypeError('network');
      return response(`Part ${part}.`);
    });
    const observed = jest.fn();
    const { result, unmount } = renderHook(() => useNativeRouterVoice({ avatar: 'moss', locale: 'en', workInput: true, onTranscript: jest.fn(), onObservedTranscript: observed }));
    await act(() => result.current.connect(true));
    act(() => { speak(180); silence(); });
    await waitFor(() => expect(observed).toHaveBeenCalledTimes(1), { timeout: 5000 });
    const parts = sent('native-input');
    expect(parts.length).toBeGreaterThan(7);
    expect(observed.mock.calls[0][1].match(/Part \d+\./g)).toHaveLength(parts.length - 1);
    const sound = new Set(parts.map(({ audio }) => audio)); let seconds = 0;
    for (const { audio } of parts) seconds += (atob(audio).length - 44) / 48_000;
    expect(seconds).toBeGreaterThan(180); expect(sound.size).toBeGreaterThan(1);
    await waitFor(() => expect(result.current.error).toBe(''));
    unmount();
  });
  it('gives the companion one message for three minutes of speech, its last part as sound', async () => {
    let part = 0;
    fetchMock.mockImplementation(async (url: string) => response(url.endsWith('native-input') ? `Part ${++part}.` : ''));
    const { result, unmount } = renderHook(() => useNativeRouterVoice({ avatar: 'moss', locale: 'en', onTranscript: jest.fn() }));
    await act(() => result.current.connect(true));
    act(() => { speak(180); silence(); });
    await waitFor(() => expect(sent('native-turn')).toHaveLength(1));
    const [turn] = sent('native-turn');
    expect(turn.said).toBe(Array.from({ length: part }, (_, index) => `Part ${index + 1}.`).join(' '));
    expect(part).toBeGreaterThan(5); expect(atob(turn.audio).slice(0, 4)).toBe('RIFF');
    unmount();
  });
  it('takes sound without a word for the end of the speech, not for more of it', async () => {
    fetchMock.mockImplementation(async (url: string) => response(url.endsWith('native-input') && sent('native-input').length === 1 ? 'Make a flow.' : ''));
    const observed = jest.fn();
    const { result, unmount } = renderHook(() => useNativeRouterVoice({ avatar: 'moss', locale: 'en', workInput: true, onTranscript: jest.fn(), onObservedTranscript: observed }));
    await act(() => result.current.connect(true));
    await act(async () => { speak(60); });
    await waitFor(() => expect(observed).toHaveBeenCalledTimes(1));
    expect(observed.mock.calls[0][1]).toBe('Make a flow.');
    act(() => speak(60)); expect(sent('native-input')).toHaveLength(2);
    unmount();
  });
  it.each([['voice_unconfigured', 1], ['voice_unavailable', 2]])('asks again only while waiting can help (%s)', async (code, times) => {
    fetchMock.mockImplementation(async (url: string) => url.endsWith('native-turn')
      ? { ok: false, status: 503, json: async () => ({ code }), body: { cancel: jest.fn() } } : response(''));
    const { result, unmount } = renderHook(() => useNativeRouterVoice({ avatar: 'moss', locale: 'en', onTranscript: jest.fn() }));
    await act(() => result.current.connect(false));
    await act(async () => { result.current.sendText('Hello'); });
    await waitFor(() => expect(result.current.error).toBe('Voice is unavailable. You can type.'));
    await waitFor(() => expect(result.current.phase).toBe(times === 1 ? 'idle' : 'thinking'));
    await waitFor(() => expect(sent('native-turn')).toHaveLength(times));
    unmount();
  });
  const refusing = (code: string, status: number) => ({ ok: false, status, json: async () => ({ code }), body: { cancel: jest.fn() } });
  it('says a missing key while the person is still speaking', async () => {
    fetchMock.mockImplementation(async (url: string) => url.endsWith('native-input') ? refusing('voice_unconfigured', 503) : response(''));
    const { result, unmount } = renderHook(() => useNativeRouterVoice({ avatar: 'moss', locale: 'en', workInput: true, onTranscript: jest.fn() }));
    await act(() => result.current.connect(true));
    await act(async () => speak(30));
    expect(result.current.phase).toBe('listening');
    expect(result.current.error).toBe('Voice is unavailable. You can type.');
    unmount();
  });
  it('keeps the rest of the speech when the service cannot recognize one part', async () => {
    let part = 0;
    fetchMock.mockImplementation(async (url: string) => !url.endsWith('native-input') ? response('') : ++part === 2 ? refusing('speech_refused', 422) : response(`Part ${part}.`));
    const observed = jest.fn();
    const { result, unmount } = renderHook(() => useNativeRouterVoice({ avatar: 'moss', locale: 'en', workInput: true, onTranscript: jest.fn(), onObservedTranscript: observed }));
    await act(() => result.current.connect(true));
    act(() => { speak(60); silence(); });
    await waitFor(() => expect(observed).toHaveBeenCalledTimes(1));
    expect(observed.mock.calls[0][1]).toBe(Array.from({ length: part }, (_, index) => `Part ${index + 1}.`).filter(words => words !== 'Part 2.').join(' '));
    expect(result.current.error).toBe('I couldn’t recognize that. Try again.');
    unmount();
  });
  it('holds what was said until the answer starts, and sends it again with what is said next', async () => {
    let part = 0;
    fetchMock.mockImplementation(async (url: string) => url.endsWith('native-turn') ? refusing('voice_unavailable', 502) : response(url.endsWith('native-input') ? `Part ${++part}.` : ''));
    const { result, unmount } = renderHook(() => useNativeRouterVoice({ avatar: 'moss', locale: 'en', onTranscript: jest.fn() }));
    await act(() => result.current.connect(true));
    act(recording);
    await waitFor(() => expect(sent('native-turn')).toHaveLength(1));
    act(recording);
    await waitFor(() => expect(sent('native-turn').at(-1).said).toBe('Part 1.'));
    unmount();
  });
  it('takes typed messages and results in any number and length', async () => {
    const { result, unmount } = renderHook(() => useNativeRouterVoice({ avatar: 'moss', locale: 'en', onTranscript: jest.fn() }));
    await act(() => result.current.connect(false));
    await act(async () => { expect(result.current.sendText('word '.repeat(5000))).toBe(true); });
    await waitFor(() => expect(sent('native-turn')[0].message).toHaveLength(24_999));
    act(() => { for (let i = 0; i < 100; i++) expect(result.current.sendTaskResult(`result-${i}`)).toBe(true); });
    unmount();
  });
  it('measures real output loudness for animation even without microphone capture', async () => {
    const { result, unmount } = renderHook(() => useNativeRouterVoice({ avatar: 'moss', locale: 'en', onTranscript: jest.fn() }));
    await act(() => result.current.connect(false));
    expect(result.current.hasMicrophone).toBe(false);
    const playback = jest.mocked(NativeRouterPlayback).mock.results.at(-1)!.value as { queuedSamples: number };
    playback.queuedSamples = 24;
    act(() => animation(100));
    expect(result.current.audioLevel).toBeCloseTo(.5);
    unmount();
  });
  it('a typed work interruption still allows the next work result to be narrated', async () => {
    const { result, unmount } = renderHook(() => useNativeRouterVoice({ avatar: 'moss', locale: 'en', onTranscript: jest.fn() }));
    await act(() => result.current.connect(false));
    act(() => {
      result.current.interrupt(false);
      result.current.sendTaskResult('new-work-result', result.current.getSessionOwner()!);
    });
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url.endsWith('native-result'))).toBe(true));
    unmount();
  });
  it('uses the injected endpoint and worklet for reset and direct work recognition', async () => {
    const request = jest.fn(async (endpoint: string, init: RequestInit) => fetchMock('/bff/' + endpoint, init));
    const transport: NativeVoiceTransport = { scopeKey: 'principal-a:workspace-a:revision-1', workletUrl: '/world/custom-capture.js', request };
    const observed = jest.fn();
    const { result, unmount } = renderHook(() => useNativeRouterVoice({ avatar: 'moss', locale: 'en', workInput: true, transport, onTranscript: jest.fn(), onObservedTranscript: observed }));
    await act(() => result.current.connect(true));
    act(recording);
    await waitFor(() => expect(observed).toHaveBeenCalledTimes(1));
    expect(request.mock.calls.map(([endpoint]) => endpoint)).toEqual(['native-reset', 'native-input']);
    expect(request.mock.calls[0][1].body).toBe('{}');
    expect(loadedWorklets).toEqual(['/world/custom-capture.js']);
    unmount();
  });

  it('revokes a changed transport scope, aborts its request and discards late recognition and old receipts', async () => {
    let release!: (value: Response) => void;
    let entered!: RequestInit;
    const first: NativeVoiceTransport = { scopeKey: 'principal-a:workspace-a:revision-1', workletUrl: '/worklet.js', request: async (endpoint, init) => {
      if (endpoint === 'native-input') { entered = init; return new Promise(resolve => { release = resolve; }); }
      return response('') as unknown as Response;
    } };
    const second: NativeVoiceTransport = { ...first, scopeKey: 'principal-b:workspace-a:revision-1', request: async () => response('') as unknown as Response };
    const observed = jest.fn();
    const { result, rerender, unmount } = renderHook(({ transport }: { transport: NativeVoiceTransport }) => useNativeRouterVoice({ avatar: 'moss', locale: 'en', workInput: true, transport, onTranscript: jest.fn(), onObservedTranscript: observed }), { initialProps: { transport: first } });
    await act(() => result.current.connect(true));
    const oldOwner = result.current.getSessionOwner()!;
    act(recording);
    await waitFor(() => expect(entered).toBeDefined());
    rerender({ transport: second });
    expect(entered.signal?.aborted).toBe(true);
    expect(result.current.connected).toBe(false);
    const oldReply = response('Obsolete owner reply.');
    const cancel = jest.spyOn(oldReply.body, 'cancel');
    await act(async () => { release(oldReply as unknown as Response); });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(observed).not.toHaveBeenCalled();
    await act(() => result.current.connect(false));
    expect(result.current.getSessionOwner()).not.toBe(oldOwner);
    act(() => expect(result.current.sendTaskResult('old-owner-receipt', oldOwner)).toBe(false));
    unmount();
  });

  it('authentication loss during recognition disconnects without delivering work', async () => {
    const observed = jest.fn();
    const transport: NativeVoiceTransport = { scopeKey: 'authenticated-fixture', workletUrl: '/worklet.js', request: async endpoint => endpoint === 'native-reset'
      ? response('') as unknown as Response
      : { ok: false, status: 401, json: async () => ({ code: 'owner_auth_required' }), body: { cancel: async () => {} } } as unknown as Response };
    const { result, unmount } = renderHook(() => useNativeRouterVoice({ avatar: 'moss', locale: 'en', workInput: true, transport, onTranscript: jest.fn(), onObservedTranscript: observed }));
    await act(() => result.current.connect(true));
    act(recording);
    await waitFor(() => expect(result.current.connected).toBe(false));
    expect(observed).not.toHaveBeenCalled();
    expect(result.current.getSessionOwner()).toBeNull();
    unmount();
  });

  it('invalid injected transport fails before reset or capture', async () => {
    const transport: NativeVoiceTransport = { scopeKey: '', workletUrl: '/worklet.js', request: fetchMock };
    const { result, unmount } = renderHook(() => useNativeRouterVoice({ avatar: 'moss', transport, onTranscript: jest.fn() }));
    await act(() => result.current.connect(true));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.connected).toBe(false);
    expect(result.current.connecting).toBe(false);
    expect(result.current.error).toBeTruthy();
    unmount();
  });

});
