Intentionally contains no `.env` files: `vitest.emulator.config.ts` points Vite's `envDir` here so the
real `.env` (live project) is never loaded during emulator tests.
