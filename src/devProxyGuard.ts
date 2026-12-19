/**
 * Allow-check for the dev server's gateway proxy (`vite.config.ts`). Dev-only:
 * nothing in the app imports this; it lives under `src/` so it can be tested.
 *
 * The proxy strips `Origin` before forwarding (gateway 0.9.x refuses any
 * browser origin it doesn't serve itself), which means the gateway can no
 * longer tell our page from another one. This check is what stops the proxy
 * from handing the machine to any other page open in the same browser.
 *
 * A request is forwarded only when:
 *  - its `Host` is `localhost` or an IP literal, and
 *  - it carries no `Origin`, or its `Origin` is that same host
 *    (`http://<Host>` or `https://<Host>`).
 *
 * The first rule is what defeats DNS rebinding. A rebinding page owns a domain
 * name it re-points at this machine, so its own origin and the `Host` it sends
 * match each other, and Vite's `allowedHosts` check does not run on proxied
 * WebSocket upgrades. A domain name in `Host` is therefore never trusted. An
 * IP literal or `localhost` cannot be re-pointed by a remote page, and those
 * are the only ways the dev server is opened (localhost, or a LAN IP via
 * `--host`).
 *
 * A request without `Origin` is let through: browsers omit it on same-origin
 * GETs, and always send it on WebSocket upgrades and cross-origin writes.
 * `Referer` and `Sec-Fetch-*` still reach the gateway, which uses them to
 * refuse a cross-site GET.
 */

export interface DevProxyRequest {
  headers: Record<string, string | string[] | undefined>;
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** `localhost`, an IPv4 literal, or a bracketed IPv6 literal (`[::1]`). */
export const isLiteralHost = (hostname: string): boolean =>
  hostname === 'localhost' || IPV4.test(hostname) || hostname.startsWith('[');

export const isFromDevPage = (request: DevProxyRequest): boolean => {
  const host = request.headers.host;
  if (typeof host !== 'string' || host === '') return false;
  let hostname: string;
  try {
    hostname = new URL(`http://${host}`).hostname;
  } catch {
    return false;
  }
  if (!isLiteralHost(hostname)) return false;
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  return origin === `http://${host}` || origin === `https://${host}`;
};
