import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false,
      includeAssets: ['favicon.svg'],
      manifest: {
        name: 'Wisteria',
        short_name: 'Wisteria',
        description: '一个能续聊老对话的多模型客户端',
        theme_color: '#F5F0FA',
        background_color: '#F4ECF6',
        display: 'standalone',
        start_url: '/',
        icons: [
          {
            src: '/favicon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico}'],
        navigateFallbackDenylist: [/^\/api/],
        // Do NOT claim clients immediately. Aggressive skipWaiting+clientsClaim
        // activated the new SW while the old tab was still running hashed
        // chunks → ChunkLoadError / blank UI that users read as "data wiped".
        // UpdateBanner calls updateServiceWorker(true) which posts SKIP_WAITING
        // and reloads atomically after the safety backup finishes.
        skipWaiting: false,
        clientsClaim: false,
        // Cache the bundled web font (霞鹜文楷 from jsDelivr) on first
        // request so it's available offline thereafter.
        runtimeCaching: [
          {
            urlPattern: ({ url }) =>
              url.hostname === 'cdn.jsdelivr.net' &&
              /\.(?:woff2?|ttf|otf)$/i.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'web-fonts',
              expiration: {
                maxEntries: 16,
                maxAgeSeconds: 365 * 24 * 60 * 60,
              },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // First scanned-PDF import downloads the recognizer runtime
            // and language data. Keep them so the next import works offline.
            urlPattern: ({ url }) =>
              url.hostname === 'cdn.jsdelivr.net' &&
              /\/(?:tesseract\.js@|tesseract\.js-core@|@tesseract\.js-data\/)/.test(
                url.pathname,
              ),
            handler: 'CacheFirst',
            options: {
              cacheName: 'tesseract-ocr',
              expiration: {
                maxEntries: 24,
                maxAgeSeconds: 365 * 24 * 60 * 60,
              },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
  server: {
    host: '0.0.0.0',
    port: 5173,
    // Same-origin proxy for Cursor Cloud Agents API (CORS only allows
    // localhost / cursor.com; production uses worker/index.ts).
    proxy: {
      '/proxy/cursor': {
        target: 'https://api.cursor.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/proxy\/cursor/, ''),
      },
    },
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    proxy: {
      '/proxy/cursor': {
        target: 'https://api.cursor.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/proxy\/cursor/, ''),
      },
    },
  },
})
