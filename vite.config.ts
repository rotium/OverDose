import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';

// Build-time env, read defensively (this project has no @types/node).
const env =
  (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } })
    .process?.env ?? {};

// Point the dev server at a running Decaid gateway.
// Override with: GATEWAY_HOST=192.168.1.42:8080 npm run dev
const GATEWAY_HOST = env.GATEWAY_HOST ?? 'localhost:8080';

// Short git commit of the build, injected by the `build` script
// (GIT_COMMIT=...). Falls back to "dev" for `npm run dev` and tarball builds.
const GIT_COMMIT = env.GIT_COMMIT ?? 'dev';

// Released version, injected from the git tag by the release workflow
// (OVERDOSE_VERSION=...). Falls back to "0.0.dev" for local/dev builds.
const APP_VERSION = env.OVERDOSE_VERSION ?? '0.0.dev';

/**
 * Strip `Origin` from proxied requests, and forward only the dev page's own.
 *
 * Gateway 0.9.x answers a browser only from origins it serves itself — the
 * skin page, the API port, the docs port. A dev server is none of those, so
 * every proxied `fetch` and WebSocket upgrade carrying our `Origin` comes back
 * 403 and the app sits on the "Can't reach the gateway" dialog. Removing the
 * header makes the request reach the device as a same-origin one.
 *
 * The allow-check is the security half and is not optional. Without it the
 * proxy would launder requests from any other page open in the same browser,
 * handing that page the machine. Matching against this request's own `Host`
 * means it tracks whatever address the dev server is reachable on — localhost,
 * or the LAN address `--host` exposes — with nothing to keep in sync.
 *
 * Only `Origin` is removed. `Referer` and `Sec-Fetch-*` must survive: they are
 * how the device tells our proxied request from one another site started, and
 * a request arriving without them is treated as a non-browser client and
 * admitted. See "Connect to Gateway During Development" in decaid's
 * doc/Skins.md.
 */
const forwardDevPageOnly = (proxy: {
  on(
    event: string,
    listener: (
      proxyRequest: { removeHeader(name: string): void; destroy(): void },
      request: { headers: Record<string, string | string[] | undefined> },
    ) => void,
  ): void;
}) => {
  const forward = (
    proxyRequest: { removeHeader(name: string): void; destroy(): void },
    request: { headers: Record<string, string | string[] | undefined> },
  ) => {
    const origin = request.headers.origin;
    const host = request.headers.host;
    const fromDevPage =
      typeof origin === 'string' &&
      typeof host === 'string' &&
      (origin === `http://${host}` || origin === `https://${host}`);
    if (origin !== undefined && !fromDevPage) {
      proxyRequest.destroy();
      return;
    }
    proxyRequest.removeHeader('origin');
  };
  proxy.on('proxyReq', forward);
  proxy.on('proxyReqWs', forward);
};

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    __GIT_COMMIT__: JSON.stringify(GIT_COMMIT),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  plugins: [solid()],
  server: {
    proxy: {
      '/api': {
        target: `http://${GATEWAY_HOST}`,
        changeOrigin: true,
        configure: forwardDevPageOnly,
      },
      '/ws': {
        target: `ws://${GATEWAY_HOST}`,
        ws: true,
        changeOrigin: true,
        configure: forwardDevPageOnly,
      },
    },
  },
});
