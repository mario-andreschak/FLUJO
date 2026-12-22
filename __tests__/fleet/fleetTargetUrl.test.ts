import { urlOn } from '@/backend/services/fleet/targetUrl';
import { peerResponseHeaders } from '@/backend/services/fleet/wire';

const HOSTILE = [
  '//evil.example/x',
  '/\\evil.example',
  '\\\\evil.example\\x',
  '/api/fleet/protocol/../../x',
  '/api/fleet/protocol/%2e%2e/%2e%2e/x',
  'http://evil.example/x',
  'https://evil.example:8443/x',
  'file:///etc/passwd',
  'javascript:alert(1)',
  '//user:pass@evil.example/x',
  '/@evil.example',
  '/x#@evil.example',
  '?//evil.example',
  '',
];

describe('addresses of calls built from a path', () => {
  it.each([
    'http://127.0.0.1:4200',
    'http://127.0.0.1:4200/',
    'https://[::1]:8443',
    'http://localhost:3000/some/base?q=1#h',
  ])('keep the protocol, host and port of %s whatever the path', origin => {
    const fixed = new URL(origin);
    for (const path of HOSTILE) {
      const target = urlOn(origin, path);
      expect([path, target.protocol, target.host, target.username, target.password]).toEqual([path, fixed.protocol, fixed.host, '', '']);
      expect(target.pathname.startsWith('/')).toBe(true);
    }
  });

  it('sets the path and the query as given', () => {
    expect(urlOn('http://127.0.0.1:4200', '/api/fleet/protocol/card?challenge=abc&address=x').href)
      .toBe('http://127.0.0.1:4200/api/fleet/protocol/card?challenge=abc&address=x');
    expect(urlOn('http://127.0.0.1:4200', '/v1/models').href).toBe('http://127.0.0.1:4200/v1/models');
  });

  it('keeps a double slash inside the path, where it cannot name a host', () => {
    const target = urlOn('http://127.0.0.1:4200', '//evil.example/x');
    expect(target.host).toBe('127.0.0.1:4200');
    expect(target.pathname).toBe('//evil.example/x');
  });
});

describe('redirects a peer gets from this FLUJO', () => {
  const origin = 'http://127.0.0.1:4200';
  const location = (value: string) => peerResponseHeaders(new Headers({ location: value }), origin, 'rpc-1').get('location');

  it('are made relative when they point at this FLUJO', () => {
    expect(location(`${origin}/chat?id=1#end`)).toBe('/chat?id=1#end');
    expect(location('/chat')).toBe('/chat');
    expect(location('chat')).toBe('/chat');
  });

  it('never turn into an address of another site', () => {
    expect(location('/.//evil.example/x')).toBe('/evil.example/x');
    expect(location(`${origin}//evil.example/x`)).toBe('/evil.example/x');
    expect(location('https://elsewhere.example/x')).toBe('https://elsewhere.example/x');
  });
});
