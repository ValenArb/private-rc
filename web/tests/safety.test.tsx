import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { parseEnrollToken } from '../src/lib/enroll';
import { fingerprintGroups, formatCode, normalizeCode } from '../src/lib/format';
import { scaleSteps } from '../src/lib/images';
import { loginPath, safeRedirect } from '../src/lib/redirect';

const ORIGIN = 'https://rc.example';

describe('safeRedirect', () => {
  it.each(['/', '/sessions/1?x=1#y', '/pair?code=ABCD2345'])('accepts %s', (path) => expect(safeRedirect(path, ORIGIN)).toBe(path));
  it.each([
    null, '', 'https://evil.com', '//evil.com', '/\\evil.com', '/.//evil.com', '/\t/evil.com', 'javascript:alert(1)',
    'sessions', '/login?next=/', '/api/auth/logout', '/x/../api/devices', '/enroll',
  ])('refuses %j', (path) => expect(safeRedirect(path, ORIGIN)).toBe('/'));
  it('survives the round trip through the login address', () => {
    const next = new URL(loginPath('/pair?code=A&b=1#c'), ORIGIN).searchParams.get('next');
    expect(safeRedirect(next, ORIGIN)).toBe('/pair?code=A&b=1#c');
  });
});

describe('markdown', () => {
  let render: (text: string) => string;
  beforeAll(async () => {
    vi.stubGlobal('location', new URL(ORIGIN));
    const { Markdown } = await import('../src/components/Markdown');
    render = (text) => renderToStaticMarkup(<Markdown text={text} />);
    vi.unstubAllGlobals();
  });
  it('shows raw HTML as text', () => {
    const html = render('<img src=x onerror=alert(1)> <script>alert(1)</script>');
    expect(html).not.toMatch(/<(img|script)/);
  });
  it.each(['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', '/api/auth/logout', 'vbscript:x'])('does not link %s', (url) => {
    expect(render(`[a](${url})`)).not.toContain('<a');
  });
  it('opens links apart and never loads images', () => {
    expect(render('[a](https://a.com)')).toContain('<a href="https://a.com/" target="_blank" rel="noopener noreferrer">');
    const image = render('![foto](https://a.com/t.png)');
    expect(image).not.toContain('<img');
    expect(image).toContain('[Imagen: foto]');
  });
});

it('reads the enrolment token from the fragment', () => {
  expect(parseEnrollToken('#token=ab_c-1')).toBe('ab_c-1');
  expect(parseEnrollToken('#x=1')).toBeNull();
});
it('normalises pairing codes', () => {
  expect(normalizeCode(' abcd-2345 ')).toBe('ABCD2345');
  expect(formatCode('abcd2')).toBe('ABCD-2');
});
it('groups fingerprints without changing their text', () => {
  expect(fingerprintGroups('ab:cd:ef')).toEqual(['ab:', 'cd:', 'ef']);
  expect(fingerprintGroups('A1B2C3D4E5')).toEqual(['A1B2', 'C3D4', 'E5']);
});
it('never enlarges images', () => {
  expect(scaleSteps(1000, 500)).toEqual([{ width: 1000, height: 500 }, { width: 800, height: 400 }]);
  expect(scaleSteps(10000, 100)[0]).toEqual({ width: 3200, height: 32 });
  expect(scaleSteps(300, 200)).toEqual([{ width: 300, height: 200 }]);
});
