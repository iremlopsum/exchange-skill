import { mutate } from '../../lib/store.mjs';
const [id, tag] = process.argv.slice(2);
await mutate(id, (d) => { d.howItWorks += `\n${tag}`; return d; });
