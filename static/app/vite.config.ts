import { proposalPlugin } from './proposal-plugin.ts';
import { defineConfig, type Plugin } from 'vite';

/**
 * Dev server only (`npm run dev`): POST /__local-replay runs the two skills on one recorded routing case with the
 * free local 7 B model (scripts/local-model.mjs). It is absent from `vite build`, so the Forge app never has it.
 */
function localReplay(): Plugin {
  return {
    name: 'skill-replay-local-model',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__local-replay', async (req, res) => {
        const send = (status: number, body: unknown) => {
          res.statusCode = status;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(body));
        };
        // A JSON content type cannot be sent cross-site without a CORS preflight, which this route never answers.
        if (req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json')) return send(405, { error: 'invalid_input: POST JSON only.' });
        let raw = '';
        for await (const chunk of req) {
          raw += chunk;
          if (raw.length > 50_000) return send(413, { error: 'invalid_input: Request too large.' });
        }
        try {
          const body = JSON.parse(raw);
          if (!body || typeof body !== 'object') return send(400, { error: 'Expected a JSON object.' });
          if (body.operation === 'route-ticket') {
            const { routeTicket } = await import('./scripts/route-ticket.mjs');
            const abort = new AbortController();
            res.once('close', () => abort.abort());
            send(200, { team: await routeTicket(body, fetch, abort.signal) });
            return;
          }
          const { runLocalReplay } = await import('./scripts/local-model.mjs');
          const { issueKey, skills } = body as { issueKey?: unknown; skills?: unknown };
          send(200, await runLocalReplay({ issueKey, skills }));
        } catch (error) {
          send(400, { error: error instanceof Error ? error.message : 'internal_error: Local run failed.' });
        }
      });
    },
  };
}

// Forge serves Custom UI from a sub-path, so every asset URL must be relative.
export default defineConfig({
  base: './',
  plugins: [localReplay(), proposalPlugin()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    modulePreload: false,
    sourcemap: false,
    rolldownOptions: { input: ['index.html', 'lab.html'] },
  },
});
