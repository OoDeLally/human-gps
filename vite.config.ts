import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { defineConfig, type Plugin } from 'vite'
import { parseLocations } from './src/debug/locations.ts'

const FILE = 'debug/locations.json'

/** Lets the debug menu read and save its list. Only exists in the dev server. */
function debugLocations(): Plugin {
  return {
    name: 'debug-locations',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__debug/locations', async (req, res) => {
        const reply = (status: number, body: string) => {
          res.statusCode = status
          res.setHeader('Content-Type', 'application/json')
          res.end(body)
        }
        try {
          if (req.method === 'GET') {
            const text = await readFile(FILE, 'utf8').catch((err: NodeJS.ErrnoException) => {
              if (err.code === 'ENOENT') return '[]'
              throw err
            })
            return reply(200, text)
          }
          if (req.method !== 'PUT' || req.headers['content-type'] !== 'application/json') return reply(405, '{"error":"Use GET or a JSON PUT"}')
          let body = ''
          for await (const chunk of req) body += chunk
          const list = parseLocations(JSON.parse(body))
          await mkdir('debug', { recursive: true })
          await writeFile(FILE, `${JSON.stringify(list, null, 2)}\n`)
          reply(200, JSON.stringify(list))
        } catch (err) {
          reply(400, JSON.stringify({ error: String(err) }))
        }
      })
    },
  }
}

export default defineConfig({ plugins: [debugLocations()] })
