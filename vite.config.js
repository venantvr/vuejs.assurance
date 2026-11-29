import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { handleDriveProxy } from './worker/index.js'

/** Sert /api/drive-proxy aussi en développement local (`npm run dev`). */
const devDriveProxy = {
  name: 'dev-drive-proxy',
  apply: 'serve',
  configureServer (server) {
    server.middlewares.use('/api/drive-proxy', async (req, res) => {
      try {
        const origin = `http://${req.headers.host || 'localhost'}`
        const webReq = new Request(`${origin}/api/drive-proxy${req.url || ''}`, {
          method: req.method,
          headers: req.headers
        })
        const webRes = await handleDriveProxy(webReq)
        res.statusCode = webRes.status
        webRes.headers.forEach((v, k) => res.setHeader(k, v))
        res.end(Buffer.from(await webRes.arrayBuffer()))
      } catch (error) {
        res.statusCode = 500
        res.end(JSON.stringify({ error: error.message }))
      }
    })
  }
}

/**
 * Le bundle produit est un IIFE : on retire `type="module" crossorigin` de la
 * balise script pour que `dist/index.html` s'ouvre aussi en double-clic (file://).
 */
const classicScriptTag = {
  name: 'classic-script-tag',
  apply: 'build',
  enforce: 'post',
  transformIndexHtml (html) {
    return html.replace(/<script type="module" crossorigin/g, '<script defer')
  }
}

export default defineConfig({
  base: './',
  plugins: [vue(), devDriveProxy, classicScriptTag],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) }
  },
  server: { open: true },
  build: {
    outDir: 'dist',
    // Un seul bundle classique : le dossier dist/ reste ouvrable en double-clic (file://)
    rollupOptions: {
      output: { format: 'iife', inlineDynamicImports: true, entryFileNames: 'assets/app.js', assetFileNames: 'assets/[name][extname]' }
    }
  }
})
