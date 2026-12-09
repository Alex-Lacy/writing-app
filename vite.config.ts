import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

// `npm run build:single` makes one self-contained HTML file you can double-click or send to someone.
// Shown in Sync, so we can tell which version a device is running. Seconds too, so two deploys in
// the same minute still count as different versions for the update banner.
const BUILD = new Date().toISOString().slice(0, 19).replace('T', ' ')

/** Writes version.json beside the page, which the running app checks to offer "Tap to update". */
const versionFile = { name: 'version-file', generateBundle(this: any) { this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: BUILD }) }) } }

export default defineConfig(({ mode }) => ({
  base: './',
  define: { __BUILD__: JSON.stringify(BUILD) },
  plugins: mode === 'single' ? [react(), viteSingleFile()] : [react(), versionFile],
  build: mode === 'single' ? { outDir: 'dist-single' } : {},
  test: { include: ['src/**/*.test.ts'] },
}) as any)
