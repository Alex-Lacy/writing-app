import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

// `npm run build:single` makes one self-contained HTML file you can double-click or send to someone.
// Shown in Sync, so we can tell which version a device is running. Seconds too, so two deploys in
// the same minute still count as different versions for the update banner.
const BUILD = new Date().toISOString().slice(0, 19).replace('T', ' ')

/** Writes version.json beside the page, which the running app checks to offer "Tap to update". */
const versionFile = { name: 'version-file', generateBundle(this: any) { this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: BUILD }) }) } }

/**
 * A content security policy for the hosted app: scripts only from the app itself, pictures only
 * from the app or pasted in, no plugins. Requests may go anywhere (your AI service, sync relays,
 * wikis). Not for the dev server (it injects inline scripts) or the single-file build (all inline).
 */
const CSP = ["default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", 'connect-src * data: blob:', "worker-src 'self'", "media-src 'self' blob:", "object-src 'none'", "base-uri 'self'", "form-action 'none'"].join('; ')
const csp = { name: 'csp', apply: 'build' as const, transformIndexHtml: (html: string) => html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`) }

export default defineConfig(({ mode }) => ({
  base: './',
  define: { __BUILD__: JSON.stringify(BUILD) },
  plugins: mode === 'single' ? [react(), viteSingleFile()] : [react(), versionFile, csp],
  build: mode === 'single' ? { outDir: 'dist-single' } : {},
  test: { include: ['src/**/*.test.ts'] },
}) as any)
