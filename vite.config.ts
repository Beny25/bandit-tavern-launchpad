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
          // @reown/@walletconnect are deliberately NOT forced into web3:
          // AppKit lazy-loads its modal chunks; forcing them in bloats the
          // initial bundle and created a circular chunk with React.
          if (
            !id.includes('@reown') &&
            !id.includes('@walletconnect') &&
            (id.includes('wagmi') || id.includes('viem') || id.includes('@tanstack'))
          )
            return 'web3';
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react-vendor';
          return undefined;
        },
      },
    },
  },
});
