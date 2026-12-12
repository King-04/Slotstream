/// <reference types="vitest/config" />
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { submissionsMiddleware } from "./server/submissions";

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

// ---------------------------------------------------------------------------
// Chain API proxy (`just frontend`)
//
// The preprod provider key (DEMETER_API_KEY or BLOCKFROST_PROJECT_ID, no VITE_
// prefix) is read from frontend/.env.local by this Node process only. The
// browser talks to /chain-api on its own origin; the dev/preview server adds
// the key on the way out. Only the reads and the two POSTs Mesh needs are
// forwarded.
// ---------------------------------------------------------------------------

type Upstream = { target: string; headers: Record<string, string>; label: string };

function chainUpstream(env: Record<string, string>, network: string): Upstream | null {
  const demeter = (env.DEMETER_API_KEY ?? "").trim();
  const blockfrost = (env.BLOCKFROST_PROJECT_ID ?? "").trim();
  if (demeter) {
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(demeter)) throw new Error("DEMETER_API_KEY in frontend/.env.local has unexpected characters");
    return { target: `https://${demeter}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`, headers: {}, label: "Demeter" };
  }
  if (blockfrost) {
    if (!/^[A-Za-z0-9]{8,64}$/.test(blockfrost)) throw new Error("BLOCKFROST_PROJECT_ID in frontend/.env.local has unexpected characters");
    return { target: `https://cardano-${network}.blockfrost.io/api/v0`, headers: { project_id: blockfrost }, label: "Blockfrost" };
  }
  return null;
}

const CHAIN_PREFIX = "/chain-api";
const ALLOWED_POSTS = new Set(["/tx/submit", "/utils/txs/evaluate"]);

function chainGuard(): (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, next: () => void) => void {
  return (req, res, next) => {
    const path = (req.url ?? "").split("?")[0]!;
    if (!path.startsWith(CHAIN_PREFIX + "/")) return next();
    const rest = path.slice(CHAIN_PREFIX.length);
    const ok = (req.method === "GET" && /^\/[A-Za-z0-9/_.-]{1,300}$/.test(rest) && !rest.includes("..")) || (req.method === "POST" && ALLOWED_POSTS.has(rest));
    if (!ok) {
      res.statusCode = 403;
      res.end("Not forwarded");
      return;
    }
    // The browser's origin and cookies stay on this side of the proxy.
    delete req.headers.cookie;
    delete req.headers.origin;
    delete req.headers.referer;
    next();
  };
}

function localServerPlugin(upstream: Upstream | null, network: string): Plugin {
  const api = upstream
    ? submissionsMiddleware({
        file: ".data/submissions.json",
        network: network as "preview" | "preprod" | "mainnet",
        chainGet: async (path) => {
          const res = await fetch(`${upstream.target}/${path}`, { headers: upstream.headers });
          if (res.status === 404) return [];
          if (!res.ok) throw new Error(`Chain API ${res.status}`);
          return res.json();
        },
      })
    : null;
  const install = (mw: { use: (fn: never) => void }) => {
    mw.use(chainGuard() as never);
    if (api) mw.use(api as never);
  };
  return {
    name: "slotstream-local-server",
    configureServer(server) {
      install(server.middlewares);
      if (upstream) server.config.logger.info(`  chain API → ${upstream.label} (${network}) via ${CHAIN_PREFIX}; key stays server-side`);
    },
    configurePreviewServer(server) {
      install(server.middlewares);
    },
  };
}

export default defineConfig(({ mode }) => {
  const shared = loadEnv(mode, "..", ""); // ../.env — read, not exposed wholesale
  const local = loadEnv(mode, ".", "VITE_"); // frontend/.env*.local
  const merged = { ...local, INDEXER_URL: shared.INDEXER_URL ?? "" };
  assertNoSecrets(merged);

  const network = (shared.CARDANO_NETWORK || "preprod").trim();
  if (!(NETWORKS as readonly string[]).includes(network)) {
    throw new Error(`CARDANO_NETWORK in ../.env must be one of ${NETWORKS.join(", ")}`);
  }
  const indexerUrl = (shared.INDEXER_URL ?? "").trim();

  const connectOrigins = [
    origin(indexerUrl),
    origin(local.VITE_CHAIN_API_URL),
    origin(local.VITE_SUBMISSIONS_API_URL),
  ].filter((o): o is string => o !== null);

  // Server-only settings from frontend/.env.local (never `define`d into the bundle).
  const serverOnly = loadEnv(mode, ".", ["DEMETER_", "BLOCKFROST_"]);
  const upstream = chainUpstream(serverOnly, network);
  const proxy = upstream
    ? {
        [CHAIN_PREFIX]: {
          target: upstream.target,
          changeOrigin: true,
          secure: true,
          rewrite: (p: string) => p.slice(CHAIN_PREFIX.length),
          headers: upstream.headers,
        },
      }
    : undefined;
  // With the proxy running, the app talks to its own origin by default.
  const chainApiUrl = local.VITE_CHAIN_API_URL || (upstream ? CHAIN_PREFIX : "");
  const submissionsApiUrl = local.VITE_SUBMISSIONS_API_URL || (upstream ? "/api" : "");

  const embed = local.VITE_EMBED === "1";
  const prodCsp = contentSecurityPolicy(connectOrigins, false);
  const devCsp = contentSecurityPolicy(connectOrigins, true);

  return {
    plugins: [
      react(),
      // Mesh's dependency tree expects Buffer/process/stream in the browser.
      nodePolyfills({ include: ["buffer", "process", "stream", "util"], globals: { Buffer: true, process: true } }),
      cspPlugin(prodCsp, devCsp, embed),
      localServerPlugin(upstream, network),
    ],
    base: embed ? "./" : "/",
    define: {
      __CARDANO_NETWORK__: JSON.stringify(network),
      __INDEXER_URL__: JSON.stringify(indexerUrl),
      "import.meta.env.VITE_CHAIN_API_URL": JSON.stringify(chainApiUrl),
      "import.meta.env.VITE_SUBMISSIONS_API_URL": JSON.stringify(submissionsApiUrl),
    },
    build: {
      target: "es2022",
      sourcemap: false,
      chunkSizeWarningLimit: 4000,
    },
    server: { port: 5173, strictPort: false, proxy },
    preview: { port: 4173, strictPort: false, proxy },
    test: {
      environment: "node",
      include: ["src/**/*.test.ts"],
    },
  };
});
