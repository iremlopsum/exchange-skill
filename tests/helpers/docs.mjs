import { newDoc, join, begin } from '../../lib/state.mjs';
const now = new Date('2026-12-08T10:00:00Z');
// Gathering exchanges with everyone joined; joinAll starts them.
export const peers = (opts = {}) => [{ name: 'web', path: '/r/web' }, { name: 'images', path: '/r/images' }].reduce((d, p) => join(d, p),
  newDoc({ id: 't', title: 'T', mode: 'peer', starter: { name: 'bff', path: '/r/bff' }, body: 'opening', now, ...opts }));
export const pair = (opts = {}) => join(
  newDoc({ id: 'p', title: 'P', mode: 'library', starter: { name: 'app', path: '/r/app' }, body: 'need', now, ...opts }),
  { name: 'kit', path: '/r/kit' });
export const joinAll = (d) => begin(d);
