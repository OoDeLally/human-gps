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

/** The raw downloads around a spot, for the debug menu. Only exists in the dev server. */
function debugSources(): Plugin {
  return {
    name: 'debug-sources',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__debug/sources', async (req, res) => {
        const reply = (status: number, body: unknown) => {
          res.statusCode = status
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify(body))
        }
        try {
          const q = new URL(req.url ?? '', 'http://localhost').searchParams
          const [x, z, r] = ['x', 'z', 'r'].map((k) => Number(q.get(k) ?? NaN)) as [number, number, number]
          if (![x, z, r].every(Number.isFinite) || r <= 0 || r > 500) return reply(400, { error: 'x, z and r have to be numbers, r up to 500' })
          // Only loaded when somebody looks at the sources.
          const { sourcesAround } = await import('./scripts/debug-sources.ts')
          const found = await sourcesAround(q.get('city') ?? '', x, z, r)
          reply(found ? 200 : 404, found ?? { error: 'No raw data here. Run "npm run city -- <id>" first.' })
        } catch (err) {
          reply(500, { error: String(err) })
        }
      })
    },
  }
}

export default defineConfig({ plugins: [debugLocations(), debugSources()] })
