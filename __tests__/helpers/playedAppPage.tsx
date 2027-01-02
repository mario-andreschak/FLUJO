/**
 * The page of an app in the window of a test, which runs no frames: it counts clicks, holds words, and asks FLUJO for what
 * apps ask. Only one that goes on keeps its clicks. Import it before the app: `jest.mock` below takes the place of the frame.
 */
import type { McpAppFrameProps } from '@/frontend/components/Chat/McpAppFrame';

interface PlayedApps {
  /** The places the apps say they know. */
  modes: McpAppFrameProps['displayMode'][];
  /** The pages that run now. */
  running: Set<object>;
  /** How often one was painted. */
  painted: number;
  /** What a page does when it has to stop. */
  stop: () => Promise<void>;
}

/** One for all parts of the test, also after FLUJO started again. */
const mockPlayed = (): PlayedApps => (globalThis as { __playedApps?: PlayedApps }).__playedApps
  ??= { modes: ['inline', 'pip', 'fullscreen'], running: new Set(), painted: 0, stop: async () => {} };

export const playedApps = mockPlayed();

jest.mock('@/frontend/components/Chat/McpAppFrame', () => {
  const { useEffect, useImperativeHandle, useRef, useState } = jest.requireMock<typeof import('react')>('react');
  function PlayedPage({ toolResultContent, displayMode, onKnown, onAppMessage, onUpdateModelContext, onRequestDisplayMode, serverName, uri }: McpAppFrameProps) {
    const [clicks, setClicks] = useState(0);
    const words = useRef<HTMLInputElement>(null);
    useEffect(() => { mockPlayed().painted += 1; });
    const name = uri.split('/').at(-1)!;
    useEffect(() => {
      const page = {};
      mockPlayed().running.add(page);
      onKnown?.({ title: name, displayModes: mockPlayed().modes });
      return () => { mockPlayed().running.delete(page); };
    }, []);
    const text = () => words.current!.value;
    return (
      <div data-testid="app">
        <button onClick={() => setClicks(clicks + 1)}>{`Clicked ${clicks} times`}</button>
        <input ref={words} aria-label="Words" />
        <output>{`Shows ${toolResultContent ? /"text":"([^"]*)/.exec(toolResultContent)?.[1] : 'nothing'}`}</output>
        <output>{`Stands ${displayMode}`}</output>
        <button onClick={() => void onAppMessage(`${name} says: ${text()}`)}>Say it</button>
        <button onClick={() => void onUpdateModelContext(`${serverName}::${uri}`, { content: [{ type: 'text', text: `${name} knows: ${text()}` }] })}>Tell it</button>
        {(['inline', 'pip', 'fullscreen'] as const).map(mode => (
          <button key={mode} onClick={() => void onRequestDisplayMode?.(mode)}>{`Ask for ${mode}`}</button>
        ))}
      </div>
    );
  }
  function PlayedFrame({ ref, ...props }: McpAppFrameProps) {
    const [life, setLife] = useState(0);
    useImperativeHandle(ref, () => ({ stop: () => mockPlayed().stop(), reload: () => setLife(before => before + 1) }), []);
    return <PlayedPage key={`${life} ${props.conversationId}`} {...props} />;
  }
  return { __esModule: true, default: PlayedFrame };
});
