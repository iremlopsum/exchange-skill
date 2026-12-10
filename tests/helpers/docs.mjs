import { newDoc, join, begin } from '../../lib/state.mjs';
const now = new Date('2026-12-08T10:00:00Z');
// Ids have makeId's shape; the store refuses anything else.
export const T = '2026-12-08-bff-t';
export const P = '2026-12-08-app-p';
// Applies a state function the way store.mutate does, so the result has the next version.
export const write = (fn, d, args) => {
  const next = fn(d, args);
  next.meta.version = d.meta.version + 1;
  return next;
};
// Gathering exchanges with everyone joined; joinAll starts them.
export const peers = (opts = {}) => [{ name: 'web', path: '/r/web' }, { name: 'images', path: '/r/images' }].reduce((d, p) => write(join, d, p),
  newDoc({ id: T, title: 'T', mode: 'peer', starter: { name: 'bff', path: '/r/bff' }, body: 'opening', now, ...opts }));
export const pair = (opts = {}) => write(join,
  newDoc({ id: P, title: 'P', mode: 'library', starter: { name: 'app', path: '/r/app' }, body: 'need', now, ...opts }),
  { name: 'kit', path: '/r/kit' });
export const joinAll = (d) => write(begin, d);
