/// <reference types="vitest/config" />
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// ---------------------------------------------------------------------------
// Configuration seams
//
// * ../.env (shared, committed) is the cardano-init connection seam. Only two
//   keys are lifted into the browser bundle: CARDANO_NETWORK and INDEXER_URL.
//   Nothing else from that file is exposed (golden rule 3).
// * frontend/.env.local holds VITE_* settings (see .env.example).
// ---------------------------------------------------------------------------

const NETWORKS = ["preview", "preprod", "mainnet"] as const;

// Values that look like credentials. VITE_* vars are public, so the build
// refuses to embed any of these.
const SECRET_PATTERNS: [RegExp, string][] = [
  [/(mainnet|preprod|preview)[A-Za-z0-9]{32}/, "a Blockfrost project id"],
  [/https?:\/\/[^/]*\.blockfrost-m1\.demeter\.run/i, "a Demeter URL (its API key is in the hostname)"],
  [/dmtr_[A-Za-z0-9]+/, "a Demeter API key"],
  [/\b(xprv|ed25519e?_sk|addr_xsk|root_xsk)[0-9a-z]+/i, "a private key"],
  [/^(\s*[a-z]+){12,}\s*$/, "a mnemonic"],
];

function assertNoSecrets(env: Record<string, string>) {
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith("VITE_") && key !== "INDEXER_URL") continue;
    for (const [re, what] of SECRET_PATTERNS) {
      if (re.test(value)) {
        throw new Error(
          `Refusing to build: ${key} looks like ${what}. Every VITE_ value is shipped ` +
            `to the browser. Put the key behind a server-side proxy and point ` +
            `VITE_CHAIN_API_URL at the proxy instead.`,
        );
      }
    }
  }
}

function origin(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

function contentSecurityPolicy(connectOrigins: string[], dev: boolean): string {
  const connect = ["'self'", ...connectOrigins, ...(dev ? ["ws:", "wss:"] : [])];
  return [
    "default-src 'self'",
    // 'wasm-unsafe-eval': Mesh's serialisation libraries compile WebAssembly.
    // Dev also needs inline scripts for React Fast Refresh; production does not.
    `script-src 'self' 'wasm-unsafe-eval'${dev ? " 'unsafe-inline'" : ""}`,
    // MUI (Emotion), Ant Design (cssinjs) and SweetAlert2 inject <style> tags.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    `connect-src ${connect.join(" ")}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "worker-src 'self' blob:",
    ...(dev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}

// frame-ancestors / X-Frame-Options are ignored in a <meta> tag, so they go
// in real response headers (dev, preview, and public/_headers for hosting).
function securityHeaders(csp: string): Record<string, string> {
  return {
    "Content-Security-Policy": `${csp}; frame-ancestors 'none'`,
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Cross-Origin-Opener-Policy": "same-origin",
  };
}

function cspPlugin(prodCsp: string, devCsp: string, embed: boolean): Plugin {
  return {
    name: "slotstream-security-headers",
    transformIndexHtml: {
      order: "pre",
      handler(html, ctx) {
        // The embedded preview inherits its host's policy; a meta CSP keyed on
        // 'self' would block its own files inside an opaque sandboxed origin.
        if (embed) return html.replace(/\s*<meta http-equiv="Content-Security-Policy"[^>]*>/, "");
        const csp = ctx.server ? devCsp : prodCsp;
        return html.replace("%SLOTSTREAM_CSP%", csp);
      },
    },
    configureServer(server) {
      server.middlewares.use((_req, res, next) => {
        for (const [k, v] of Object.entries(securityHeaders(devCsp))) res.setHeader(k, v);
        next();
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((_req, res, next) => {
        for (const [k, v] of Object.entries(securityHeaders(prodCsp))) res.setHeader(k, v);
        next();
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const shared = loadEnv(mode, "..", ""); // ../.env — read, not exposed wholesale
  const local = loadEnv(mode, ".", "VITE_"); // frontend/.env*.local
  const merged = { ...local, INDEXER_URL: shared.INDEXER_URL ?? "" };
  assertNoSecrets(merged);

  const network = (shared.CARDANO_NETWORK || "preview").trim();
  if (!(NETWORKS as readonly string[]).includes(network)) {
    throw new Error(`CARDANO_NETWORK in ../.env must be one of ${NETWORKS.join(", ")}`);
  }
  const indexerUrl = (shared.INDEXER_URL ?? "").trim();

  const connectOrigins = [
    origin(indexerUrl),
    origin(local.VITE_CHAIN_API_URL),
    origin(local.VITE_SUBMISSIONS_API_URL),
  ].filter((o): o is string => o !== null);

  const embed = local.VITE_EMBED === "1";
  const prodCsp = contentSecurityPolicy(connectOrigins, false);
  const devCsp = contentSecurityPolicy(connectOrigins, true);

  return {
    plugins: [
      react(),
      // Mesh's dependency tree expects Buffer/process/stream in the browser.
      nodePolyfills({ include: ["buffer", "process", "stream", "util"], globals: { Buffer: true, process: true } }),
      cspPlugin(prodCsp, devCsp, embed),
    ],
    base: embed ? "./" : "/",
    define: {
      __CARDANO_NETWORK__: JSON.stringify(network),
      __INDEXER_URL__: JSON.stringify(indexerUrl),
    },
    build: {
      target: "es2022",
      sourcemap: false,
      chunkSizeWarningLimit: 4000,
    },
    server: { port: 5173, strictPort: false },
    test: {
      environment: "node",
      include: ["src/**/*.test.ts"],
    },
  };
});
