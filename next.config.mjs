// Plain-JS config on purpose: the npm package (`npx flujo-ai`) runs `next start`
// on end-user machines without TypeScript installed, and a next.config.ts would
// make Next try to npm-install typescript there at runtime (which fails).
import path from 'path';
import { statSync } from 'node:fs';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACES_TRACE_IGNORE = '**/workspaces/**';

/**
 * Next writes our own code into every server file that uses it, about 40 copies in development, and a source map of every
 * package with it. Sharing the code and mapping only our own takes a first start from 7 GB of memory to 4.3 GB (#1984).
 */
function keepDevelopmentSmall(config, isServer) {
  const groups = config.optimization?.splitChunks?.cacheGroups;
  if (isServer && groups) {
    groups.own = {
      test: /[\\/]src[\\/]/,
      chunks: 'all',
      minChunks: 2,
      minSize: 0,
      maxInitialRequests: Infinity,
      maxAsyncRequests: Infinity,
    };
  }
  for (const plugin of config.plugins ?? []) {
    if (plugin.constructor.name === 'EvalSourceMapDevToolPlugin') plugin.options.exclude = /[\\/]node_modules[\\/]/;
  }
}

const CHATS = ['app/(chats)/layout', 'app/(chats)/page', 'app/(chats)/chat/page', 'talk'];
const onlyInChats = (users) => users.every((user) => CHATS.includes(user));

/** By the name of the file, whether it takes a module with these users. The first that fits has it. */
const START_FILES = {
  frame: (users) => users.includes('app/layout'),
  chats: (users) => users.includes('app/(chats)/layout') && onlyInChats(users),
  'chats-and-others': (users) => users.includes('app/(chats)/layout'),
  'chat-talk': (users) => users.includes('talk') && onlyInChats(users),
};

/** A browser asks for six files at a time, so on a slow line the many small files of the first page came in many rounds. */
function bringStartInFewFiles(config) {
  const groups = config.optimization?.splitChunks?.cacheGroups;
  if (!groups) return;
  // This one would divide the styles once more, into six files before the first page.
  config.plugins = config.plugins.filter((plugin) => plugin.constructor.name !== 'CssChunkingPlugin');
  Object.entries(START_FILES).forEach(([name, takes], place) => {
    groups[name] = {
      name,
      test: (module, { chunkGraph }) => /^(javascript|css)\//.test(module.type)
        && takes(Array.from(chunkGraph.getModuleChunksIterable(module), (user) => user.name)),
      chunks: 'all',
      enforce: true,
      priority: 100 - place,
    };
  });
}

const WORDS_LOADER = path.join(__dirname, 'scripts/words-of-a-language.cjs');

/**
 * Next builds what runs at the start (src/instrumentation.ts) apart from the pages and routes, so the first request after a
 * start loaded all of FLUJO's code a second time and nobody got an answer for half a second (#2119). Built like the routes, the
 * start has loaded it for them.
 */
function shareCodeWithTheStart(config) {
  const { entry } = config;
  config.entry = async () => {
    const entries = await entry();
    const routes = Object.entries(entries).find(([name]) => /^app[\\/].*[\\/]route$/.test(name))?.[1];
    if (entries.instrumentation && routes) entries.instrumentation.layer = routes.layer;
    return entries;
  };
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Allow a local build to be prepared without replacing a running server's assets.
  distDir: process.env.FLUJO_NEXT_DIST_DIR || '.next',
  // Workload capabilities bind the exact loopback origin and Host. NextURL
  // normalizes numeric loopback hosts to localhost unless Proxy sees the
  // original URL; preserve it so the existing strict guards can verify it.
  skipProxyUrlNormalize: true,
  /* config options here */
  // Production installs check application code; CI's root config still checks
  // the test suite. Next otherwise checks tests before hiding their diagnostics.
  typescript: {
    tsconfigPath: 'tsconfig.build.json',
  },
  experimental: {
    // This project needs a custom webpack hook for native modules/WASM, which
    // makes Next opt out of its build worker by default. Keeping the whole
    // production compilation in the CLI process pushes large builds past
    // Node's normal heap limit. Re-enable the worker and Webpack's lower-memory
    // graph representation instead of requiring users/CI to raise NODE_OPTIONS.
    webpackBuildWorker: true,
    webpackMemoryOptimizations: true,
    // Every request crosses the local-origin proxy, which clones request bodies.
    // Next otherwise clips that clone at 10 MiB and still forwards the partial
    // body, leaving large chat-completion JSON unterminated. Normal follow-up
    // turns are append-only, but edits, retries, and first sends can legitimately
    // carry the full transcript, so retain enough headroom for those paths.
    proxyClientMaxBodySize: '100mb',
    // Load each route when it is first used. Loading all of them at start held
    // the only thread for seconds just as a restarted FLUJO began to accept
    // connections, so a burst of chats waited behind pages nobody asked for and
    // Windows refused the connections it could not queue (#757).
    preloadEntriesOnStart: false,
    // A page asked for while FLUJO cannot be reached opens when it can be again, instead of the error page of the browser.
    useOffline: true,
  },
  // Pin the workspace root to this project. Without this, a stray
  // package-lock.json in a parent dir (e.g. the user's home folder) makes
  // Next infer the wrong root and install/resolve deps like typescript in the
  // wrong place, breaking `next build`.
  outputFileTracingRoot: __dirname,
  // Both SDKs locate their native executables relative to import.meta.url,
  // unpdf loads its PDF.js build with a runtime import, and @hyzyla/pdfium
  // reads its WebAssembly file from next to itself. Keep Node's
  // installed-package lookup when the built app moves machines.
  serverExternalPackages: ['@openai/codex-sdk', '@anthropic-ai/claude-agent-sdk', 'unpdf', '@hyzyla/pdfium', 'flujo-factory', 'modal'],
  // Runtime workspace data can contain Windows junctions such as the legacy
  // Content.IE5 cache link. It is never a deployable application dependency,
  // so keep it out of Next's output traces.
  outputFileTracingExcludes: {
    '*': [WORKSPACES_TRACE_IGNORE, 'versions/**', '.claude/worktrees/**', '.tmp/**', 'goal-acceptance-artifacts/**', 'soak-artifacts/**', 'test-outputs/**'],
  },
  // CORS for `/api/*` is defense-in-depth secondary to the fail-closed origin
  // guard in `src/middleware.ts` (#142). We do NOT advertise a wildcard
  // `Access-Control-Allow-Origin: *` for the blanket `/api` surface: even if the
  // guard were ever bypassed, a cross-origin page must not be told it may read
  // `/api` responses. The value is narrowed to the local dev origin, consistent
  // with the `/api/env` override (#141). The public OpenAI-compatible `/v1/*`
  // API sets its own permissive CORS in-handler and is not matched here.
  async headers() {
    return [
      {
        source: '/api/:path*',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: 'http://localhost:4200' },
          { key: 'Access-Control-Allow-Methods', value: 'GET, OPTIONS' },
          { key: 'Access-Control-Allow-Headers', value: '*' },
          { key: 'Vary', value: 'Origin' },
        ],
      },
      // Defense-in-depth for /api/env (#141): this route can return DECRYPTED
      // secrets (`?includeSecrets=true`). Even though `assertLocalRequest` already
      // rejects cross-origin callers, do NOT advertise a wildcard ACAO here so the
      // response is never cross-origin readable if the guard were ever bypassed.
      // This block is more specific and comes after the wildcard, so its
      // Access-Control-Allow-Origin value overrides the '*' above for /api/env.
      // (In-app calls are same-origin and don't rely on CORS.)
      {
        source: '/api/env',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: 'http://localhost:4200' },
          { key: 'Vary', value: 'Origin' },
        ],
      },
    ];
  },
  transpilePackages: [
    '@flujo-ai/avatar-sdk',
    '@mui/material',
    '@mui/icons-material',
    '@mui/system',
    '@mui/utils',
    '@emotion/react',
    '@emotion/styled',
    'mcp-stdio-oauth',
    '@modelcontextprotocol/ext-tasks',
  ],
  turbopack: {
    rules: { '*.words': { loaders: [WORDS_LOADER], type: 'asset' } },
  },
  // Increase the webpack chunk loading timeout and configure other performance settings
  webpack: (config, { dev, isServer }) => {
    // Trusted build-time composition, not a runtime plugin loader. Ordinary
    // builds keep the empty adapter and retain their existing behavior.
    const parentModule = process.env.FLUJO_NATIVE_PARENT_MODULE;
    if (parentModule && process.env.FLUJO_EXECUTION_ADAPTER_MODULE) {
      throw new Error('Select one trusted execution composition.');
    }
    const adapterModule = parentModule && isServer
      ? path.join(__dirname, 'src/backend/execution/extensions/configuredNativeSource.ts')
      : parentModule ? undefined : process.env.FLUJO_EXECUTION_ADAPTER_MODULE;
    if (parentModule && isServer) {
      if (!path.isAbsolute(parentModule) || !statSync(parentModule).isFile()) {
        throw new Error('FLUJO_NATIVE_PARENT_MODULE must name an existing absolute server module.');
      }
      const defaultParentModule = path.join(__dirname, 'src/backend/execution/extensions/configuredNativeParent');
      config.resolve ??= {};
      config.resolve.alias = { ...config.resolve.alias,
        '@/backend/execution/extensions/configuredNativeParent$': parentModule,
        [`${defaultParentModule}$`]: parentModule,
        [`${defaultParentModule}.ts$`]: parentModule,
      };
    }
    if (adapterModule) {
      if (!path.isAbsolute(adapterModule) || !statSync(adapterModule).isFile()) {
        throw new Error('FLUJO_EXECUTION_ADAPTER_MODULE must name an existing absolute server module.');
      }
      config.resolve ??= {};
      // Next's tsconfig paths plugin rewrites @/* before Webpack's alias hook.
      // Match the rewritten source as well, including explicit .ts imports.
      const defaultAdapterModule = path.join(__dirname, 'src/backend/execution/extensions/configuredAdapter');
      config.resolve.alias = { ...config.resolve.alias,
        '@/backend/execution/extensions/configuredAdapter$': adapterModule,
        [`${defaultAdapterModule}$`]: adapterModule,
        [`${defaultAdapterModule}.ts$`]: adapterModule,
      };
    }
    // No webpack cache on disk. Measured in December 2026 for builds: it is 2.9 GB
    // after one build and grows with every further one, and the compiler then
    // holds up to 8.3 GB of memory instead of 5.6 GB, more than many computers
    // that update FLUJO have. It is also too large for GitHub's cache.
    // Measured for development: a second start took 15 minutes and 17 GB with it,
    // 3 minutes and 6 GB without. Edits stay fast, because Next keeps the modules
    // in memory itself.
    config.cache = false;
    if (dev) keepDevelopmentSmall(config, isServer);
    else if (isServer) shareCodeWithTheStart(config);
    else bringStartInFewFiles(config);

    // Only apply these settings in development mode
    if (dev && !isServer) {
      // Increase chunk loading timeout to 60 seconds (60000ms)
      config.output = {
        ...config.output,
        chunkLoadTimeout: 60000,
      };

      // Optimize for development performance
      config.optimization = {
        ...config.optimization,
        runtimeChunk: 'single',
        splitChunks: {
          chunks: 'all',
          cacheGroups: {
            vendors: {
              test: /[\\/]node_modules[\\/](?!.*\.css$)/,  // Exclude CSS files from vendors chunk
              name: 'vendors',
              priority: -10,
              reuseExistingChunk: true,
            },
            styles: {
              name: 'styles',
              test: /\.css$/,
              chunks: 'all',
              enforce: true,
              priority: 20,
            },
          },
        },
      };

      // Configure watchOptions for better file watching
      config.watchOptions = {
        ...config.watchOptions,
        poll: 1000, // Check for changes every second
        aggregateTimeout: 300, // Delay before rebuilding
      };
    }

    // Exclude node binary files from being processed by webpack
    config.externals = [...(config.externals || []),
      {
        sharp: 'commonjs sharp',
        'node-gyp-build': 'commonjs node-gyp-build'
      }
    ];

    // Handle binary modules properly
    config.module = {
      ...config.module,
      rules: [
        ...(config.module?.rules || []),
        {
          test: /\.node$/,
          use: 'node-loader',
        },
        {
          test: /\.words$/,
          use: WORDS_LOADER,
          type: 'asset/resource',
          // A page of an older FLUJO still gets the words of a language, because only what stands behind the ? changes.
          generator: { filename: 'static/words/[name].json?[contenthash]', publicPath: '/_next/', emit: !isServer },
        },
        {
          // Who takes one part from its index does not get all the others with it.
          test: /[\\/]src[\\/](frontend[\\/]components[\\/]ui|shared[\\/]types)[\\/].*\.tsx?$/,
          sideEffects: false,
        },
      ],
    };

    // Enable WebAssembly
    config.experiments = {
      ...config.experiments,
      asyncWebAssembly: true,
    };

    return config;
  },
};

export default nextConfig;
