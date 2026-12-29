import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const isProd = process.env.NODE_ENV === "production";

const csp = [
  "default-src 'self'",
  isProd
    ? "script-src 'self' 'unsafe-inline'"
    : "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "base-uri 'self'",
].join("; ");

const isPortableStandalone = process.env.KAOYAN_OPEN_STANDALONE === "1";

export default {
  ...(isPortableStandalone ? { output: "standalone" } : {}),
  outputFileTracingRoot: repoRoot,
  serverExternalPackages: ["better-sqlite3"],
  transpilePackages: [
    "@kaoyan-open/kernel-schema",
    "@kaoyan-open/scheduler-engine",
    "@kaoyan-open/print-qr",
    "@kaoyan-open/byok-client",
    "@kaoyan-open/app-core",
  ],
  devIndicators: false,
  logging: false,
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(self), microphone=()" },
        ],
      },
    ];
  },
};
