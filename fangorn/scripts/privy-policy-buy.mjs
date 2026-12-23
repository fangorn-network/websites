#!/usr/bin/env node
// Adds the rule the MCP `buy` tool needs (worker/buy.js) to Fangorn's signer policy in Privy: let Fangorn's key sign an
// x402 payment from a person's own wallet, and nothing more. That's eth_signTypedData_v4 of USDC's
// TransferWithAuthorization (EIP-3009), on Base, with exactly the types x402's `exact` scheme signs (@x402/evm's
// authorizationTypes). Other USDC typed data (Permit, an open-ended approval) stays denied. The policy's other rules
// (the Data Registry one, for publishes) are left as they are: any ALLOW rule allows.
//
//   node scripts/privy-policy-buy.mjs <policy id>             show the policy and the rule it would add
//   node scripts/privy-policy-buy.mjs <policy id> --apply     add it
//     --sepolia      Base Sepolia's USDC and chain instead of Base's
//     --no-message   leave out the TransferWithAuthorization condition (if Privy refuses it): any USDC typed data then
//
// It asks for the Privy app secret, and the authorization key when the policy has an owner, without showing them
// (or reads PRIVY_APP_SECRET / PRIVY_AUTHORIZATION_KEY). The authorization key is the Worker's PRIVY_PRIVATE_KEY
// (`wallet-auth:…`). Nothing secret is printed.
import { PrivyClient } from '@privy-io/node';

const args = process.argv.slice(2);
const policyId = args.find((a) => !a.startsWith('--'));
const apply = args.includes('--apply'), sepolia = args.includes('--sepolia'), noMessage = args.includes('--no-message');
const appId = process.env.PRIVY_APP_ID ?? 'cmnxrwbjl00aa0dlart5xkemq'; // wrangler.jsonc vars
if (!policyId) {
  console.error('usage: node scripts/privy-policy-buy.mjs <policy id> [--apply] [--sepolia] [--no-message]\n  (the policy id: Privy dashboard → Policies → your signer\'s policy)');
  process.exit(2);
}

/** Asks on the terminal without echoing what's typed. */
function secret(question) {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    if (!stdin.isTTY) return reject(new Error(`${question}: no terminal to ask on (set it in the environment instead)`));
    stdout.write(`${question}: `);
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    let value = '';
    const done = (v) => { stdin.setRawMode(false); stdin.pause(); stdin.off('data', on); stdout.write('\n'); resolve(v); };
    const on = (s) => {
      for (const ch of s) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') return done(value);
        if (ch === '\u0003') { stdout.write('\n'); process.exit(130); }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', on);
  });
}

// Circle's USDC: what x402 `exact` payments here are made in (src/x402.js; production's own 402s ask for it).
const NET = sepolia
  ? { chainId: '84532', usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', label: 'Base Sepolia' }
  : { chainId: '8453', usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', label: 'Base' };

// @x402/evm's authorizationTypes, verbatim.
const TYPES = { TransferWithAuthorization: [
  { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
  { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
] };

const rule = {
  name: `x402 USDC payment (${NET.label})`.slice(0, 50),
  method: 'eth_signTypedData_v4',
  conditions: [
    { field_source: 'ethereum_typed_data_domain', field: 'chainId', operator: 'eq', value: NET.chainId },
    { field_source: 'ethereum_typed_data_domain', field: 'verifyingContract', operator: 'eq', value: NET.usdc },
    // Holds for every TransferWithAuthorization; its job is pinning the types, so only that primary type matches.
    ...(noMessage ? [] : [{ field_source: 'ethereum_typed_data_message', typed_data: { primary_type: 'TransferWithAuthorization', types: TYPES }, field: 'validAfter', operator: 'gte', value: '0' }]),
  ],
  action: 'ALLOW',
};

const appSecret = process.env.PRIVY_APP_SECRET || await secret('Privy app secret (App settings → API keys)').catch((e) => { console.error(e.message); process.exit(2); });
if (!appSecret) { console.error('no app secret'); process.exit(2); }
const privy = new PrivyClient({ appId, appSecret });

let policy;
try { policy = await privy.policies().get(policyId); }
catch (e) { console.error(`couldn't read policy ${policyId}: ${e.status ?? ''} ${e.message}\n(check the id, and that the secret is this app's: ${appId})`); process.exit(1); }

console.log(`\npolicy ${policy.id} "${policy.name}"  chain_type=${policy.chain_type}  owner=${policy.owner_id ?? 'none'}`);
for (const r of policy.rules ?? []) {
  console.log(`  rule ${r.id} "${r.name}": ${r.method} → ${r.action}`);
  for (const c of r.conditions ?? []) console.log(`      ${c.field_source}.${c.field} ${c.operator} ${JSON.stringify(c.value)}${c.typed_data ? ` (${c.typed_data.primary_type})` : ''}`);
}
const has = (policy.rules ?? []).find((r) => r.method === rule.method && r.action === 'ALLOW'
  && (r.conditions ?? []).some((c) => c.field === 'verifyingContract' && String(c.value).toLowerCase() === NET.usdc.toLowerCase()));
if (has) { console.log(`\nAlready there: rule ${has.id} "${has.name}" allows USDC typed data. Nothing to do.`); process.exit(0); }

console.log('\nwould add:\n' + JSON.stringify(rule, null, 2));
if (!apply) { console.log(`\nDry run. To add it:  node scripts/privy-policy-buy.mjs ${policyId} --apply${sepolia ? ' --sepolia' : ''}${noMessage ? ' --no-message' : ''}`); process.exit(0); }

let authKey = process.env.PRIVY_AUTHORIZATION_KEY;
if (policy.owner_id && !authKey) authKey = await secret('This policy has an owner. Authorization key (wallet-auth:…, the Worker\'s PRIVY_PRIVATE_KEY)');
authKey = authKey?.trim().replace(/^wallet-auth:/, '');

try {
  const added = await privy.policies().createRule(policyId, { ...rule, ...(authKey && { authorization_context: { authorization_private_keys: [authKey] } }) });
  console.log(`\nAdded rule ${added.id} "${added.name}". Buying can sign payments now; publishing is unchanged.`);
} catch (e) {
  const why = `${e.status ?? ''} ${e.message}`.trim();
  console.error(`\nPrivy refused the rule: ${why}`);
  if (!noMessage && /typed|message|types|primary/i.test(why)) {
    console.error(`It's the TransferWithAuthorization condition. Without it the rule still pins Base + USDC (but would also allow a USDC Permit):\n  node scripts/privy-policy-buy.mjs ${policyId} --apply${sepolia ? ' --sepolia' : ''} --no-message`);
  } else if (/owner|authoriz|signature|401|403/i.test(why)) {
    console.error('It wants the owner\'s signature: run again and give the authorization key (the Worker\'s PRIVY_PRIVATE_KEY).');
  }
  process.exit(1);
}
