import { withSentryConfig } from "@sentry/nextjs/config"

// Bubble privacy (Soda Labs ERC-7984 confidential tokens). Off unless the flag is exactly "true" and a proxy URL is
// configured; see .env.example. The proxy must be https in production (http only for local dev), otherwise onboarding
// signatures and re-encrypted handles would travel in plaintext; an unusable URL leaves Bubble off instead of failing.
const resolveBubbleProxyUrl = () => {
  const raw = process.env.BUBBLE_CELO_PROXY_URL
  if (process.env.NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED !== "true" || !raw) {
    return undefined
  }
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    console.warn(
      "Bubble privacy disabled: BUBBLE_CELO_PROXY_URL is not a valid URL",
    )
    return undefined
  }
  const { protocol } = parsed
  const allowed =
    protocol === "https:" ||
    (protocol === "http:" && process.env.NODE_ENV !== "production")
  if (!allowed) {
    console.warn(
      `Bubble privacy disabled: BUBBLE_CELO_PROXY_URL must use https (got ${protocol})`,
    )
    return undefined
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, "")
}
const bubbleProxyUrl = resolveBubbleProxyUrl()

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactCompiler: true,
  reactStrictMode: true,

  transpilePackages: [
    "@goodwidget/superfluid-campaign-widget",
    "@goodwidget/citizen-claim-widget",
    "@goodwidget/ai-credits-widget",
    "@goodwidget/bridging-widget",
    "@goodwidget/goodreserve-widget",
    "@goodwidget/streaming-widget",
    "@goodwidget/core",
    "@goodwidget/embed",
    "@goodwidget/ui",
    "react-native-web",
  ],

  turbopack: {
    resolveAlias: {
      "react-native": "react-native-web",
    },
  },

  webpack: (config) => {
    config.resolve.alias = {
      ...config.resolve.alias,
      "react-native$": "react-native-web",
    }
    config.resolve.extensions = [
      ".web.js",
      ".web.jsx",
      ".web.ts",
      ".web.tsx",
      ...(config.resolve.extensions ?? []),
    ]
    return config
  },

  env: {
    NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA: process.env.VERCEL_GIT_COMMIT_SHA,
    TAMAGUI_TARGET: "web",
    // The Bubble environment the user's AES key belongs to (the proxy actually used), see src/lib/soda/config.ts.
    // Always set, and empty without a usable proxy: src/lib/soda/flags.ts keeps Bubble off in the browser unless it
    // is non-empty, and a value here overrides one set by hand in the environment.
    NEXT_PUBLIC_BUBBLE_KEY_ENV: bubbleProxyUrl
      ? new URL(bubbleProxyUrl).host
      : "",
  },
  images: {
    minimumCacheTTL: 31536000,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "**.amazonaws.com",
        port: "",
        pathname: "/**",
      },
      {
        protocol: "https",
        hostname: "**.gooddollar.org",
        port: "",
        pathname: "/**",
      },
    ],
  },
  // The Bubble proxy sends no CORS headers, so the browser reaches it through our own origin. Only the two endpoints
  // the client calls are forwarded; nothing is registered when Bubble privacy is off.
  rewrites: async () =>
    bubbleProxyUrl
      ? ["onboard", "encrypt-to-user"].map((endpoint) => ({
          source: `/bubble-celo/${endpoint}`,
          destination: `${bubbleProxyUrl}/${endpoint}`,
        }))
      : [],
  redirects: async () => [
    {
      source: "/terms-of-use",
      destination: "https://gooddollar.org/terms-of-use",
      permanent: true,
    },
    {
      source: "/privacy-policy",
      destination: "https://gooddollar.org/privacy-policy",
      permanent: true,
    },
  ],
  headers: async () => {
    const headers = [
      {
        // Anti-clickjacking: only GoodWallet itself and delta may iframe us.
        // The delta mobile app uses a native WebView (top-level document), which frame-ancestors does not affect.
        source: "/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value:
              "frame-ancestors 'self' https://delta.app https://*.delta.app;",
          },
        ],
      },
      {
        //Allow browsers to cache content from public folder for one week, to cut down on the number of edge requests
        source: "/:all*(.png|.jpg|.jpeg|.gif|.svg|.ico|.webp|.webmanifest)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=604800, must-revalidate",
          },
        ],
      },
    ];
    if (process.env.VERCEL_NO_INDEX === "true") {
      headers.push({
        headers: [
          {
            key: "X-Robots-Tag",
            value: "noindex",
          },
        ],
        source: "/:path*",
      });
    }
    return headers;
  },
};

const nextConfigWithSentry = withSentryConfig(nextConfig, {
  // For all available options, see:
  // https://github.com/getsentry/sentry-webpack-plugin#options

  org: "gooddollar",
  project: process.env.VERCEL_SENTRY_PROJECT_NAME,
  authToken: process.env.VERCEL_SENTRY_AUTH_TOKEN,

  // Only print logs for uploading source maps in CI
  silent: !process.env.CI,

  // For all available options, see:
  // https://docs.sentry.io/platforms/javascript/guides/nextjs/manual-setup/

  // Upload a larger set of source maps for prettier stack traces (increases build time)
  widenClientFileUpload: true,

  // Uncomment to route browser requests to Sentry through a Next.js rewrite to circumvent ad-blockers.
  // This can increase your server load as well as your hosting bill.
  // Note: Check that the configured route will not match with your Next.js middleware, otherwise reporting of client-
  // side errors will fail.
  // tunnelRoute: "/monitoring",

  // Hides source maps from generated client bundles
  sourcemaps: {
    delete: true,
  },

  webpack: {
    // Enables automatic instrumentation of Vercel Cron Monitors. (Does not yet work with App Router route handlers.)
    automaticVercelMonitors: false,
    treeshake: {
      // Automatically tree-shake Sentry logger statements to reduce bundle size
      removeDebugLogging: true,
    },
  },
});

export default nextConfigWithSentry;
