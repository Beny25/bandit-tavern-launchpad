import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('@ammora-protocol')) return 'ammora-sdk';
          if (id.includes('wagmi') || id.includes('viem') || id.includes('@tanstack')) return 'web3';
          if (id.includes('react')) return 'react-vendor';
          return undefined;
        },
      },
    },
  },
});
