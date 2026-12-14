import { cp, rename } from 'node:fs/promises';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const localPdfAssets: Plugin = {
  name: 'local-pdf-assets',
  apply: 'build',
  async writeBundle({ dir }) {
    const packageRoot = resolve('node_modules/pdfjs-dist');
    const outputRoot = resolve(dir!, 'pdf-assets');
    await Promise.all(['cmaps', 'standard_fonts'].map(directory =>
      cp(resolve(packageRoot, directory), resolve(outputRoot, directory), { recursive: true })
    ));
    await cp(resolve(packageRoot, 'LICENSE'), resolve(outputRoot, 'LICENSE'));
  },
};

const androidPdfEntry: Plugin = {
  name: 'android-pdf-entry',
  apply: 'build',
  async writeBundle({ dir }) {
    const output = resolve(dir!);
    await rename(resolve(output, 'android-pdf.html'), resolve(output, 'index.html'));
  },
};

export default defineConfig(({ mode }) => {
  const windowsBuild = mode === 'windows';
  const androidPdfBuild = mode === 'android-pdf';
  return {
    plugins: androidPdfBuild ? [react(), localPdfAssets, androidPdfEntry] : [react(), localPdfAssets],
    base: './',
    build: {
      outDir: windowsBuild ? 'dist-windows' : 'dist-android',
      emptyOutDir: true,
      ...(androidPdfBuild && { rollupOptions: { input: resolve('android-pdf.html') } }),
      ...(windowsBuild && {
        rollupOptions: {
          input: { main: resolve('index.html'), pdfScript: resolve('pdf-script.html') },
        },
      }),
    },
  };
});
