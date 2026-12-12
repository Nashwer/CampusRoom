import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig(async ({ mode, command }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const prism = mode === 'prism'
  const demo = mode === 'demo' && command === 'serve'
  return {
    build: { emptyOutDir: true },
    plugins: [vue(), demo && (await import('./demo/fixtures.js')).default()],
    server: {
      host: '127.0.0.1',
      proxy: demo
        ? undefined
        : {
            '/api': {
              target: prism ? 'http://127.0.0.1:4010' : env.API_TARGET || 'http://127.0.0.1:3000',
              ...(prism
                ? {
                    rewrite: (path) => path.replace(/^\/api/, ''),
                    headers: { Cookie: 'room_session=mock-session' },
                  }
                : {}),
            },
          },
    },
  }
})
