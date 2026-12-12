import type { Plugin } from 'vite';

/**
 * Dev server only (`npm run dev`): /__proposal/suggest and /__proposal/replay reach the free local 7 B model on
 * 127.0.0.1 (scripts/proposal.mjs), for loopback clients only. Absent from `vite build`, so Forge never has it.
 */
export function proposalPlugin(): Plugin {
  return {
    name: 'skill-replay-proposal',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__proposal', (req, res) => {
        void import('./scripts/proposal.mjs').then(({ handleProposal }) => handleProposal(req, res)).catch(() => res.destroy());
      });
    },
  };
}
