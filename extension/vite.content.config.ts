import { resolve } from 'node:path'
import { defineConfig } from 'vite'

// chrome.scripting can only inject a classic script, so the content script is built
// separately into one self-contained file. Runs after the main build and adds to its output.
export default defineConfig({
  build: {
    outDir: process.env.OUT_DIR ?? 'dist',
    emptyOutDir: false,
    copyPublicDir: false,
    lib: {
      entry: resolve(import.meta.dirname, 'src/content/index.ts'),
      formats: ['iife'],
      name: 'BrowseAgentContent',
      fileName: () => 'content.js',
    },
  },
})
