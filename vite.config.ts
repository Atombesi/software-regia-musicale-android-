import { cp } from 'node:fs/promises';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const localPdfAssets: Plugin = {
  name: 'local-pdf-assets',
  apply: 'build',
  async writeBundle({ dir }) {
    const packageRoot = resolve('node_modules/pdfjs-dist');
    const outputRoot = resolve(dir ?? 'dist', 'pdf-assets');
    await Promise.all(['cmaps', 'standard_fonts'].map(directory =>
      cp(resolve(packageRoot, directory), resolve(outputRoot, directory), { recursive: true })
    ));
    await cp(resolve(packageRoot, 'LICENSE'), resolve(outputRoot, 'LICENSE'));
  },
};

export default defineConfig(({ mode }) => {
  const windowsBuild = mode === 'windows';
  return {
    plugins: windowsBuild ? [react(), localPdfAssets] : [react()],
    base: './',
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      ...(windowsBuild && {
        rollupOptions: {
          input: { main: resolve('index.html'), pdfScript: resolve('pdf-script.html') },
        },
      }),
    },
  };
});
