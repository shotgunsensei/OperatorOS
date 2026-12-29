import { CALLCOMMAND_PROVIDER_CALLBACK_PATHS, CALLCOMMAND_PROVIDER_HOST_PATTERN, CALLCOMMAND_PROVIDER_FORWARDED_HOST_PATTERN, CALLCOMMAND_PROVIDER_INTERNAL_HOST_PATTERN } from '../../packages/modules/callcommand-provider-callbacks.mjs';

/** @type {import('next').NextConfig} */
const isMobileBuild = process.env.MOBILE_BUILD === '1';
const isDev = process.env.NODE_ENV !== 'production';
// Header matching avoids Next's implicit `params.host` query injection. Preserve
// case-insensitive canonical HTTPS host spelling without a named capture/port wildcard.
const FIELDNODE_MANAGEMENT_HOST = 'fieldnode.operatoros.net'
  .replace(/[a-z]/g, letter => `[${letter}${letter.toUpperCase()}]`).replace(/\./g, '\\.') + '(?::443)?';

// Next.js currently emits inline bootstrap/style content for this mixed
// server/client application. Keep that compatibility explicit while closing
// every other browser content channel. Phase 39 tracks removal of
// `unsafe-inline` as a dated medium-risk follow-up; adopting per-request nonces
// would force the entire application into dynamic rendering and must be done as
// a measured migration rather than an unreviewed production switch.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://*.operatoros.net wss://*.operatoros.net",
  "media-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isDev ? [] : ['upgrade-insecure-requests']),
].join('; ');

const SHARED_SECURITY_HEADERS = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  },
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=31536000; includeSubDomains',
  },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Cross-Origin-Resource-Policy', value: 'same-site' },
  {
    key: 'Content-Security-Policy',
    value: CONTENT_SECURITY_POLICY,
  },
];

function resolveApiUrl() {
  const internalApiUrl = process.env.INTERNAL_API_URL;
  const publicApiUrl = process.env.NEXT_PUBLIC_API_URL;
  const configured = internalApiUrl || publicApiUrl;

  if (!configured) {
    const message =
      'Missing API URL configuration: set INTERNAL_API_URL or NEXT_PUBLIC_API_URL for non-dev builds.';
    if (isDev) {
      console.warn(message);
      return 'http://localhost:5001';
    }
    throw new Error(message);
  }

  return configured.replace(/\/$/, '');
}

const nextConfig = {
  reactStrictMode: false,
  transpilePackages: ['@operatoros/sdk'],
  // The Replit deployer runs `npm install` against this pnpm workspace,
  // producing a flat node_modules with a different `@types/react` /
  // `eslint` graph than the pnpm-locked dev install. That mismatch makes
  // `next build`'s built-in lint+typecheck pass spuriously fail (e.g. a
  // stray `bigint` widening of `ReactNode`, or ESLint 9 removing
  // `useEslintrc`/`extensions`). The authoritative checks already run in
  // dev/CI via the mandatory `pnpm typecheck` step in
  // `pnpm build:production`, so we skip the redundant Next pass here to keep the
  // production build reproducible. The authoritative root `lint` and
  // `typecheck` commands run before this production build in the release gate.
  typescript: { ignoreBuildErrors: true },
  eslint: { ignoreDuringBuilds: true },
  // The transpiled `@operatoros/sdk` package is authored as ESM TypeScript
  // and uses explicit `.js` extensions in its relative imports
  // (e.g. `export * from './catalog.js'`). `tsc` resolves these to the
  // `.ts` sources via `moduleResolution`, but webpack does not unless we
  // teach it to try the TS extensions first. This `extensionAlias` is
  // additive — real `.js` files still resolve because `.js` stays in the
  // candidate list — and is required for the web app to import the shared
  // ecosystem registry helpers from the SDK.
  webpack: (config, { dev }) => {
    // Optional local verification for workspaces that cannot fit the
    // Webpack pack cache. Optimize and emit the same app; skip only the
    // reusable cache write, not build, type, lint, or release assertions.
    if (!dev && process.env.OPERATOROS_LOCAL_LOW_DISK_BUILD === '1') config.cache = false;
    config.resolve = config.resolve || {};
    config.resolve.extensionAlias = {
      ...(config.resolve.extensionAlias || {}),
      '.js': ['.ts', '.tsx', '.js', '.jsx'],
    };
    return config;
  },
  ...(isMobileBuild ? {
    output: 'export',
    distDir: 'out',
    images: { unoptimized: true },
  } : {}),
  ...(!isMobileBuild ? {
    async headers() {
      return [
        {
          source: '/:path*',
          headers: SHARED_SECURITY_HEADERS,
        },
      ];
    },
    async rewrites() {
      const apiUrl = resolveApiUrl();
      return {
        // Replit attaches api.operatoros.net to this same public Next.js
        // port. This MUST be a beforeFiles rewrite: an array/afterFiles
        // rewrite lets real Next routes such as /, /sso, and /logout win
        // before the API proxy is considered.
        beforeFiles: [
          // Keep the public hub inside Next; middleware rejects private paths.
          { source: '/', has: [{ type: 'header', key: 'host', value: '[lL][uU][nN][cC][hH][bB][rR][eE][aA][kK]\\.[oO][pP][eE][rR][aA][tT][oO][rR][oO][sS]\\.[nN][eE][tT]\\.?(?::[0-9]+)?' }], destination: '/lunch-break' },
          // Frozen PR19 path families only. The central gateway independently
          // checks methods, UUIDs, exact assets and appliance allowed_path.
          ...[
            '/manage', '/manage/', '/manage/device-status', '/manage/device-status/attention', '/manage/device-status/pairing', '/manage/device-status/connected',
            '/manage/assets/index-B5aEKOjw.css', '/manage/assets/index-BWuDwhpj.js',
            '/manage/api/auth/operatoros/status', '/manage/api/auth/operatoros/signup',
            '/manage/api/auth/operatoros/setup/confirm', '/manage/api/auth/operatoros/link',
            '/manage/api/auth/operatoros/consume', '/manage/api/auth/operatoros/mfa/verify',
            '/manage/api/auth/operatoros/mfa/status', '/manage/api/auth/operatoros/mfa/recovery',
            '/manage/api/auth/me', '/manage/api/auth/logout', '/manage/api/nodes',
            '/manage/api/nodes/:nodeId([0-9a-fA-F-]{36})',
            '/manage/api/nodes/:nodeId([0-9a-fA-F-]{36})/enrollment',
            '/manage/api/nodes/:nodeId([0-9a-fA-F-]{36})/revoke',
            '/manage/api/nodes/:nodeId([0-9a-fA-F-]{36})/access',
            '/manage/api/users', '/manage/api/users/:userId([0-9a-fA-F-]{36})', '/manage/api/audit',
            '/manage/nodes/:nodeId([0-9a-fA-F-]{36})/console',
            '/manage/nodes/:nodeId([0-9a-fA-F-]{36})/api/v1/:path*',
          ].map(source => ({ source, has: [{ type: 'header', key: 'host', value: FIELDNODE_MANAGEMENT_HOST }], destination: `${apiUrl}/v1/modules/fieldnode${source}` })),
          // Existing carrier callback URLs use /v1, not the browser /api alias.
          // Exact fixed paths and hosts only; no captured parameters or query
          // mutation. Middleware accepts POST only, Fastify verifies signatures.
          ...CALLCOMMAND_PROVIDER_CALLBACK_PATHS.flatMap(source => [
            { source, has: [{ type: 'header', key: 'host', value: CALLCOMMAND_PROVIDER_HOST_PATTERN }],
              missing: [{ type: 'header', key: 'x-forwarded-host' }], destination: `${apiUrl}${source}` },
            ...[CALLCOMMAND_PROVIDER_HOST_PATTERN, CALLCOMMAND_PROVIDER_INTERNAL_HOST_PATTERN].map(hostValue => ({
              source, has: [{ type: 'header', key: 'host', value: hostValue }, { type: 'header', key: 'x-forwarded-host', value: CALLCOMMAND_PROVIDER_FORWARDED_HOST_PATTERN }],
              destination: `${apiUrl}${source}`,
            })),
          ]),
          // Keep the public FieldNode root inside this Next request. An
          // absolute middleware rewrite can be treated as an upstream proxy
          // behind TLS termination, re-entering the private module gate.
          {
            source: '/',
            has: [{ type: 'host', value: 'fieldnode\\.operatoros\\.net' }],
            destination: '/fieldnode',
          },
          {
            source: '/:path*',
            has: [{ type: 'host', value: 'api.operatoros.net' }],
            destination: `${apiUrl}/:path*`,
          },
          // Every registered platform/module host advertises /healthz. Keep
          // operational endpoints public and unconditional. These belong in
          // beforeFiles so no current or future app route can shadow them.
          {
            source: '/healthz',
            destination: `${apiUrl}/healthz`,
          },
          {
            source: '/readyz',
            destination: `${apiUrl}/readyz`,
          },
        ],
        afterFiles: [
          {
            source: '/api/:path*',
            destination: `${apiUrl}/v1/:path*`,
          },
          {
            source: '/ws/:path*',
            destination: `${apiUrl}/:path*`,
          },
        ],
        fallback: [],
      };
    },
    // Marketing-redesign Phase 1 route split.
    //
    // The console (and all of its sub-surfaces — Platform Command, per-
    // module pages, invite-accept) now lives under `/app/*`. Old root
    // URLs (`/platform`, `/apps/:slug`, `/invites/:token`) are emitted
    // by transactional emails, audit logs, and external bookmarks, so
    // we 308-redirect them to their `/app/...` equivalents instead of
    // breaking them.
    //
    // 308 (permanent) is chosen so user agents update bookmarks and
    // crawlers update their indices; the API-side email templates can
    // migrate to the new paths in a follow-up without an interim period
    // of double-handling.
    async redirects() {
      return [
        { source: '/platform',         destination: '/app/platform',         permanent: true },
        { source: '/platform/:path*',  destination: '/app/platform/:path*',  permanent: true },
        { source: '/apps/:slug',       destination: '/app/apps/:slug',       permanent: true },
        { source: '/invites/:token',   destination: '/app/invites/:token',   permanent: true },
      ];
    },
  } : {}),
};

export default nextConfig;
