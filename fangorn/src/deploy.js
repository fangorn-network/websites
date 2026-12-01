// A deploy request → the ops repo's apps/<name>.json (github.com/fangorn-network/ops, README "Add an app"). Shared by
// the deploy page, /api/apps and /api/deploy, which check again. No types, schemas or rules: those go through a PR by hand.
//
// What an app follows: a list of rules, each westmarch's stitch pattern (src/core/stitcher.js patternsOf):
//   0xabc…/kelp     one repo
//   0xabc…/*        everything one publisher publishes (a personal app follows its owner's this way)
//   0xabc…/kelp-*   one publisher's repos whose names start with kelp-
//   kelp            every publisher's repo named kelp  (also written */kelp)
//   kelp-*          every publisher's repos whose names start with kelp-  (at least 3 characters before the *)
// Not "*" (every repo: that's the registry) or /regex/ (the pool would take it, but it's easy to get wrong and slow).

export const OPS_REPO = 'fangorn-network/ops';
export const NETWORKS = { baseSepolia: 'Base Sepolia', base: 'Base mainnet' };
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const NAME_RULE = /^[A-Za-z0-9._-]{1,100}\*?$/;
const MIN_PREFIX = 3; // a prefix over every publisher's repos: shorter is close to following everything
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const MAX_INSTRUCTIONS = 4000;
const MAX_FOLLOW = 50;

const fail = (message) => Object.assign(new Error(message), { status: 400 });

/** One follow rule, as typed → its normal form (publisher lowercased, `*\/x` → `x`), or throws a 400 saying why. */
export function followRule(text) {
  const t = String(text ?? '').trim();
  const i = t.indexOf('/');
  const publisher = i < 0 ? null : t.slice(0, i), name = i < 0 ? t : t.slice(i + 1);
  if (t === '*' || t === '*/*') throw fail('follow: not "*" (every repo on Fangorn): name a publisher or a repo');
  if (publisher != null && publisher !== '*' && !ADDRESS.test(publisher)) throw fail(`follow: "${t}": the publisher is a 0x address`);
  if (name !== '*' && !NAME_RULE.test(name)) throw fail(`follow: "${t}": a repo name is letters, digits and . _ -, with an optional * at the end`);
  if (publisher == null || publisher === '*') {
    if (name === '*') throw fail('follow: not "*" (every repo on Fangorn): name a publisher or a repo');
    if (name.endsWith('*') && name.length - 1 < MIN_PREFIX) throw fail(`follow: "${t}": a prefix over every publisher needs at least ${MIN_PREFIX} characters before the *`);
    return name;
  }
  return `${publisher.toLowerCase()}/${name}`;
}

/**
 * What a rule follows: { kind, publisher?, repo?, prefix? }.
 * kind: 'repo' (one repo), 'publisher' (all of theirs), 'publisherPrefix', 'name' (every publisher's repo of that name), 'prefix'.
 */
export function followKind(rule) {
  const i = rule.indexOf('/');
  const publisher = i < 0 ? null : rule.slice(0, i), name = i < 0 ? rule : rule.slice(i + 1);
  if (publisher == null) return name.endsWith('*') ? { kind: 'prefix', prefix: name.slice(0, -1) } : { kind: 'name', repo: name };
  if (name === '*') return { kind: 'publisher', publisher };
  if (name.endsWith('*')) return { kind: 'publisherPrefix', publisher, prefix: name.slice(0, -1) };
  return { kind: 'repo', publisher, repo: name };
}

/** The deployed name: <name> on mainnet, <name>-sepolia on testnet. Also the app's subdomain. */
export const deployedName = (name, network) => network === 'base' ? name : `${name}-sepolia`;

/**
 * { name, title?, network, follow (array or newline/comma text), publishPerDay?, publishView?, instructions? }
 * → { name, config }: config is apps/<name>.json. Throws a 400 saying what's wrong.
 */
export function appOf(input = {}) {
  const name = String(input.name ?? '').trim();
  if (!NAME.test(name)) throw fail('name: lowercase letters, digits and dashes, up to 50, not starting or ending with a dash');
  if (name.endsWith('-sepolia')) throw fail('name: not ending in -sepolia (the network adds that)');
  if (!Object.hasOwn(NETWORKS, input.network)) throw fail(`network: ${Object.keys(NETWORKS).join(' or ')}`);
  const follow = [...new Set((Array.isArray(input.follow) ? input.follow : String(input.follow ?? '').split(/[\s,]+/)).map((f) => String(f).trim()).filter(Boolean).map(followRule))];
  if (!follow.length) throw fail('follow: at least one rule (a publisher/repo, a publisher/*, or a repo name)');
  if (follow.length > MAX_FOLLOW) throw fail(`follow: up to ${MAX_FOLLOW} rules`);
  const publishPerDay = Number(input.publishPerDay ?? 0);
  if (!Number.isInteger(publishPerDay) || publishPerDay < 0 || publishPerDay > 10_000) throw fail('publishPerDay: a whole number from 0 to 10,000');
  const publishView = String(input.publishView ?? '').trim();
  if (publishView && !REPO.test(publishView)) throw fail('publishView: a repo name (letters, digits, . _ -)');
  const title = String(input.title ?? '').trim().slice(0, 80);
  const instructions = String(input.instructions ?? '').trim();
  if (instructions.length > MAX_INSTRUCTIONS) throw fail(`instructions: up to ${MAX_INSTRUCTIONS} characters`);
  const config = {
    ...(title && { name: title }),
    network: input.network,
    follow,
    ...(publishView && { publishView }),
    ...(publishPerDay && { publishPerDay }),
    ...(instructions && { instructions }),
  };
  return { name, config };
}
