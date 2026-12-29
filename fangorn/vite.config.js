import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// The SDK reads `process.env` in two places a browser reaches, so merely importing it
// throws "process is not defined" before any of our code runs. `lib/fangorn.js` pulls in
// the storage providers unconditionally, so deep-importing does not avoid it.
//
// Replaced surgically rather than defining `process.env` wholesale: that would also
// rewrite `process.env.NODE_ENV`, which Vite and React rely on for the dev/prod split.
//
//   PINATA_UPLOAD_RETRIES — module scope in lib/providers/storage/utils.js.
//     `Number(undefined ?? 6)` keeps the SDK's own default of 6.
//
//   FANGORN_LOG_WINDOW — read by the SDK's getLogsInWindows. `undefined` keeps each
//     network's own window (AppConfig.logWindow: 10k blocks on Base Sepolia). A fixed
//     value here would override it, and anything past the RPC's cap fails every scan.
const SDK_ENV_SHIM = {
  'process.env.PINATA_UPLOAD_RETRIES': 'undefined',
  'process.env.FANGORN_LOG_WINDOW': 'undefined',
}

// `vite` and `vite preview` run without the Worker. /api/repos (the registry) goes where worker/index.js sends it,
// so the account hub doesn't fall back to its slow chain scan. The Worker's other routes (/api/me, /api/tokens,
// /api/publish, /mcp, /apps/…) go to FANGORN_API when it's set: a `wrangler dev` (http://127.0.0.1:8787) or a
// deployed portal (https://sepolia.fangorn.network). Unset, they aren't served, and the Token & plan tab says so.
// Not VITE_-prefixed: it's for the dev server only, never inlined into the build.
const proxyOf = (api) => ({
  '/api/repos': {
    target: 'https://registry-sepolia.fangorn.network',
    changeOrigin: true,
    rewrite: (path) => path.replace(/^\/api\/repos/, '/repos'),
  },
  ...(api && Object.fromEntries(['/api', '/oauth/', '/.well-known/oauth-', '/mcp', '/publish', '/apps/'].map((p) => [p, { target: api, changeOrigin: true }]))),
})

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, '')
  const proxy = proxyOf(env.FANGORN_API)
  // The site's network (src/fangorn.js). Checked here so a typo fails the build, not the page.
  if (env.VITE_NETWORK && !['baseSepolia', 'base'].includes(env.VITE_NETWORK)) throw new Error(`VITE_NETWORK must be baseSepolia or base, not "${env.VITE_NETWORK}"`)
  return {
  plugins: [react()],
  server: { proxy },
  preview: { proxy },
  // The Fangorn SDK is a file:-linked sibling with its own node_modules. Dedupe
  // the packages we also depend on so the app and the SDK share ONE copy —
  // otherwise the viem clients we pass in and the CIDs the engine builds cross
  // a version boundary and misbehave.
  resolve: {
    dedupe: ['viem', 'multiformats', '@ipld/dag-cbor', '@ipld/car'],
    // Privy's card onramp imports @stripe/crypto, which imports @stripe/stripe-js, whose main entry adds its own
    // Stripe.js to the page on import. Stripe's onramp script then reuses that copy instead of loading the release it
    // was built for, and the card form fails ("paymentMethodTypes is no longer supported"). The /pure entry adds
    // nothing until loadStripe() is called, so Stripe's script loads the release it needs.
    alias: [{ find: /^@stripe\/stripe-js$/, replacement: '@stripe/stripe-js/pure' }],
  },

  // The shim is needed in BOTH places. `define` covers the build; the dev-server
  // dependency pre-bundle is a separate pass that `define` does not reach, and it is
  // where the error actually surfaces.
  //
  // Vite 8 warns that `optimizeDeps.esbuildOptions` is deprecated in favour of
  // `optimizeDeps.rolldownOptions`. Do not take that suggestion yet: measured on
  // v8.0.16 against a cold `node_modules/.vite`, `rolldownOptions.define` is silently
  // ignored and the dep chunk keeps its bare `process.env`, while `esbuildOptions`
  // still substitutes correctly. Re-test on the next Vite major before switching —
  // and re-test by grepping the built chunk, not by trusting the absence of a warning.
  define: SDK_ENV_SHIM,
  optimizeDeps: {
    esbuildOptions: { define: SDK_ENV_SHIM },
  },
  }
})
