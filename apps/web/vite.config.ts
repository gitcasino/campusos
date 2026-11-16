import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

function faviconHtmlPlugin(): Plugin {
  return {
    name: 'campusos-favicon-html',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (!ctx.bundle) return html;

        const favicon = Object.values(ctx.bundle).find(
          (file) =>
            file.type === 'asset' &&
            /(^|\/)campusos_favicon-[^/]+\.png$/.test(file.fileName)
        );
        if (!favicon) return html;

        return html.replace(
          /<link\b(?=[^>]*\bid="app-favicon")[^>]*>/,
          `<link rel="icon" type="image/png" id="app-favicon" href="/${favicon.fileName}" />`
        );
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), faviconHtmlPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8787',
        changeOrigin: true,
      },
    },
  },
});