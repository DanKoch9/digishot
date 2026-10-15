import { defineConfig } from 'vite';
import { resolve } from 'path';
import { criticalCssPlugin } from './scripts/critical-css.mjs';

export default defineConfig({
  publicDir: false,
  plugins: [criticalCssPlugin()],
  build: {
    outDir: 'public',
    emptyOutDir: false,
    rollupOptions: {
      input: {
        styles: resolve(import.meta.dirname, 'src/styles.css'),
      },
      output: {
        assetFileNames: (assetInfo) => {
          if (assetInfo.name && assetInfo.name.endsWith('.css')) {
            return 'styles.min.css';
          }
          return '[name].[ext]';
        },
      },
    },
    cssMinify: true,
  },
});
