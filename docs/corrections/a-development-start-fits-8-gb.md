# Starting FLUJO from its source fits a computer with 8 GB of memory

The contributor guide promises it. By December 25, 2026 the first start needed 9.8 GB and a second one 17 GB. A Mac on
GitHub has 7 GB: it swapped for half an hour until the check gave up, and the walk through the guide was red.

Two things had grown with the code. Next kept every compiled piece again for a cache on disk, and wrote our own code into
each of about 40 server files. `next.config.mjs` now stores no cache, shares that code and leaves out source maps of
packages. A first start needs 4.3 GB, and the server is ready 6 seconds after an edit instead of 82.

When the walk through the guide gets slow on the Mac, measure the memory first. Do not give it more time.

Enforced by:
- `__tests__/config/nextConfig.test.ts`

Verified by:
- `node scripts/contributor-guide.mjs` (the contributor-guide job of `.github/workflows/verify-full.yml`, on Ubuntu and macOS)
