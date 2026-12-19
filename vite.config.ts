import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';
import { isFromDevPage, type DevProxyRequest } from './src/devProxyGuard';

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
 * Gateway proxy for the dev server: forward only the dev page's own requests,
 * and strip their `Origin`.
 *
 * Gateway 0.9.x answers a browser only from origins it serves itself — the
 * skin page, the API port, the docs port. A dev server is none of those, so
 * every proxied `fetch` and WebSocket upgrade carrying our `Origin` comes back
 * 403 and the app sits on the "Can't reach the gateway" dialog. Removing the
 * header makes the request reach the device as a same-origin one.
 *
 * The allow-check (`isFromDevPage`) is the security half and is not optional:
 * without it the proxy would launder requests from any other page open in the
 * same browser, handing that page the machine. It runs in `bypass`, before
 * anything is forwarded, for HTTP and WebSocket requests alike; a refused
 * request gets Vite's plain 404 and never reaches the gateway. See
 * `src/devProxyGuard.ts` for the rules and why `Host` must be an IP or
 * localhost.
 *
 * Only `Origin` is removed. `Referer` and `Sec-Fetch-*` must survive: they are
 * how the device tells our proxied request from one another site started, and
 * a request arriving without them is treated as a non-browser client and
 * admitted. See "Connect to Gateway During Development" in decaid's
 * doc/Skins.md.
 */
const devPageOnly = (request: DevProxyRequest) =>
  isFromDevPage(request) ? undefined : false;

const stripOrigin = (proxy: {
  on(
    event: 'proxyReq' | 'proxyReqWs',
    listener: (proxyRequest: { removeHeader(name: string): void }) => void,
  ): void;
}) => {
  const strip = (proxyRequest: { removeHeader(name: string): void }) =>
    proxyRequest.removeHeader('origin');
  proxy.on('proxyReq', strip);
  proxy.on('proxyReqWs', strip);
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
        bypass: devPageOnly,
        configure: stripOrigin,
      },
      '/ws': {
        target: `ws://${GATEWAY_HOST}`,
        ws: true,
        changeOrigin: true,
        bypass: devPageOnly,
        configure: stripOrigin,
      },
    },
  },
});
