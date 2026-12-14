import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        // Split heavy vendors into stable chunks (pattern from ObraFlow):
        // the browser reuses each part across deploys instead of refetching
        // one ~1.8MB bundle, and the PWA static cache actually helps.
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined
          if (/node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(id))
            return 'vendor-react'
          if (id.includes('@tanstack')) return 'vendor-query'
          if (/node_modules[\\/](recharts|d3-[^\\/]+)[\\/]/.test(id) || id.includes('victory-vendor'))
            return 'vendor-charts'
          if (id.includes('@astryxdesign')) return 'vendor-astryx'
          if (id.includes('@heroicons')) return 'vendor-icons'
          return undefined
        },
      },
    },
  },
})
