// Location of the maintainer's private spikes/ folder, read by the record-* scripts. Never written to.
// Default: the folder next to the repository checkout. SPIKES_DIR overrides it.
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const root = process.env.SPIKES_DIR ? pathToFileURL(`${process.env.SPIKES_DIR.replace(/\/$/, '')}/`) : new URL('../../../../spikes/', import.meta.url);

/** URL of a file under spikes/; throws a readable error when the folder is absent (public clone). */
export function spikesUrl(path) {
  if (!existsSync(root)) throw new Error(`spikes/ not found at ${root.pathname}: this script rebuilds recorded data and needs the maintainer's private folder (set SPIKES_DIR). The recorded JSON files are already committed.`);
  return new URL(path, root);
}
