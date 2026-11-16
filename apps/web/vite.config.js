import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
function faviconHtmlPlugin() {
    return {
        name: 'campusos-favicon-html',
        transformIndexHtml: {
            order: 'post',
            handler: function (html, ctx) {
                if (!ctx.bundle)
                    return html;
                var favicon = Object.values(ctx.bundle).find(function (file) {
                    return file.type === 'asset' &&
                        /(^|\/)campusos_favicon-[^/]+\.png$/.test(file.fileName);
                });
                if (!favicon)
                    return html;
                return html.replace(/<link\b(?=[^>]*\bid="app-favicon")[^>]*>/, "<link rel=\"icon\" type=\"image/png\" id=\"app-favicon\" href=\"/".concat(favicon.fileName, "\" />"));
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
