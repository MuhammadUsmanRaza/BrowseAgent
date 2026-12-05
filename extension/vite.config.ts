import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { findConfigProblem } from './src/lib/config-check.ts'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, 'VITE_')
  // Fail the build rather than ship a secret key to users.
  const problem = findConfigProblem(env.VITE_SUPABASE_PUBLISHABLE_KEY)
  if (problem) throw new Error(problem)

  return {
    plugins: [react(), tailwindcss()],
    build: {
      outDir: process.env.OUT_DIR ?? 'dist',
      emptyOutDir: true,
      modulePreload: { polyfill: false },
      rolldownOptions: {
        input: {
          sidepanel: resolve(import.meta.dirname, 'sidepanel.html'),
          background: resolve(import.meta.dirname, 'src/background.ts'),
        },
        output: {
          // The manifest needs a fixed name for the service worker file.
          entryFileNames: (chunk) =>
            chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js',
        },
      },
    },
  }
})
