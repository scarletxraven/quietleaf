import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  base: '/quietleaf/',
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      manifest: {
        name: 'Quietleaf Reading App',
        short_name: 'Quietleaf',
        description: 'Your private offline reading library',
        theme_color: '#f7f6f2',
        background_color: '#f7f6f2',
        display: 'standalone',
        start_url: '/quietleaf/',
        scope: '/quietleaf/',
        icons: [
          {
            src: '/quietleaf/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any maskable'
          },
          {
            src: '/quietleaf/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable'
          },
          {
            src: '/quietleaf/icon.svg',
            sizes: 'any',
            type: 'image/svg+xml'
          }
        ]
      },
      workbox: {
        navigateFallbackDenylist: [/^\/api\//]
      }
    })
  ],
  server: {
    port: 5173
  }
});
