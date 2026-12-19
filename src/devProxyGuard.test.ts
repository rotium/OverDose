import { describe, expect, it } from 'vitest';
import { isFromDevPage, isLiteralHost } from './devProxyGuard';

const req = (host?: string, origin?: string) => ({
  headers: { host, origin },
});

describe('isLiteralHost', () => {
  it('accepts localhost and IP literals', () => {
    expect(isLiteralHost('localhost')).toBe(true);
    expect(isLiteralHost('127.0.0.1')).toBe(true);
    expect(isLiteralHost('192.168.3.95')).toBe(true);
    expect(isLiteralHost('[::1]')).toBe(true);
  });

  it('rejects domain names, which a remote page can re-point', () => {
    expect(isLiteralHost('attacker.com')).toBe(false);
    expect(isLiteralHost('localhost.attacker.com')).toBe(false);
    expect(isLiteralHost('127.0.0.1.nip.io')).toBe(false);
    expect(isLiteralHost('tablet.local')).toBe(false);
  });
});

describe('isFromDevPage', () => {
  it('forwards the dev page on localhost or a LAN IP', () => {
    expect(isFromDevPage(req('localhost:5173', 'http://localhost:5173'))).toBe(true);
    expect(isFromDevPage(req('192.168.1.20:5173', 'http://192.168.1.20:5173'))).toBe(true);
    expect(isFromDevPage(req('[::1]:5173', 'http://[::1]:5173'))).toBe(true);
    expect(isFromDevPage(req('localhost:5173', 'https://localhost:5173'))).toBe(true);
  });

  it('forwards a request with no Origin (same-origin GET)', () => {
    expect(isFromDevPage(req('localhost:5173'))).toBe(true);
  });

  it('refuses another page in the same browser', () => {
    expect(isFromDevPage(req('localhost:5173', 'https://evil.example'))).toBe(false);
    expect(isFromDevPage(req('localhost:5173', 'http://localhost:3000'))).toBe(false);
    expect(isFromDevPage(req('localhost:5173', 'null'))).toBe(false);
  });

  it('refuses a DNS-rebinding page even though its Origin matches Host', () => {
    expect(
      isFromDevPage(req('attacker.com:5173', 'http://attacker.com:5173')),
    ).toBe(false);
    expect(isFromDevPage(req('attacker.com:5173'))).toBe(false);
  });

  it('refuses a request without a usable Host', () => {
    expect(isFromDevPage(req(undefined, 'http://localhost:5173'))).toBe(false);
    expect(isFromDevPage(req(''))).toBe(false);
    expect(isFromDevPage(req('bad host'))).toBe(false);
  });
});
