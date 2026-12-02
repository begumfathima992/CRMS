import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    // Listen on the network so phones/tablets on the same Wi-Fi can open http://<this-computer's-IP>:5173
    host: true,
    // Always 5173: CLIENT_URL lists this port, so silently moving to 5174 would break sign-in.
    port: 5173,
    strictPort: true,
    proxy: { '/api': 'http://localhost:3000' },
  },
});
