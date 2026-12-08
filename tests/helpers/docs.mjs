import { newDoc } from '../../lib/state.mjs';
export const peers = (opts = {}) => newDoc({
  id: 't', title: 'T', mode: 'peer',
  starter: { name: 'bff', path: '/r/bff' },
  others: [{ name: 'web', path: '/r/web' }, { name: 'images', path: '/r/images' }],
  body: 'opening', now: new Date('2026-12-08T10:00:00Z'), ...opts,
});
export const pair = (opts = {}) => newDoc({
  id: 'p', title: 'P', mode: 'library',
  starter: { name: 'app', path: '/r/app' },
  others: [{ name: 'kit', path: '/r/kit' }],
  body: 'need', now: new Date('2026-12-08T10:00:00Z'), ...opts,
});
export const joinAll = (d, join) => d.participants.reduce((x, p) => join(x, { name: p.name }), d);
