// Buy one priced read from a view over x402: asks, shows what it costs and who is paid, and pays only with --pay.
//
//   node scripts/buy.mjs <url> [--pay] [--max 0.05] [--post '<json body>']
//   BUYER_KEY=0x…   the buyer's private key (USDC on the network the view asks for; no gas needed)
//
// e.g. node scripts/buy.mjs 'https://pool-sepolia.fangorn.network/<view>/search?q=kelp' --pay
// Without --pay nothing is signed. --max (USD, default 0.05) refuses anything dearer.

import { x402Client, x402HTTPClient } from '@x402/core/client';
import { registerExactEvmScheme } from '@x402/evm/exact/client';
import { privateKeyToAccount } from 'viem/accounts';

const args = process.argv.slice(2), flag = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const url = args.find((a) => /^https?:/.test(a)), pay = args.includes('--pay'), max = Number(flag('--max') ?? 0.05), body = flag('--post');
if (!url) { console.error("usage: node scripts/buy.mjs <url> [--pay] [--max 0.05] [--post '<json>']"); process.exit(2); }

const init = body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body } : {};
const first = await fetch(url, init);
if (first.status !== 402) { console.log(`${first.status}: not priced (no payment asked)\n${(await first.text()).slice(0, 500)}`); process.exit(first.ok ? 0 : 1); }

const account = process.env.BUYER_KEY ? privateKeyToAccount(process.env.BUYER_KEY) : null;
const client = new x402Client();
if (account) registerExactEvmScheme(client, { signer: account });
const http = new x402HTTPClient(client);
const required = http.getPaymentRequiredResponse((name) => first.headers.get(name), await first.json().catch(() => undefined));
const ask = required.accepts[0], usd = Number(ask.amount) / 1e6; // USDC: 6 decimals
console.log(`asks $${usd} on ${ask.network}, paid to ${ask.payTo}${account ? `, from ${account.address}` : ''}`);
if (!pay) { console.log('nothing paid: add --pay to buy'); process.exit(0); }
if (!account) { console.error('BUYER_KEY: the buyer\'s private key'); process.exit(2); }
if (usd > max) { console.error(`$${usd} is over --max ${max}: not paid`); process.exit(1); }

const payload = await client.createPaymentPayload(required);
const paid = await fetch(url, { ...init, headers: { ...init.headers, ...http.encodePaymentSignatureHeader(payload) } });
let receipt = null;
try { receipt = http.getPaymentSettleResponse((name) => paid.headers.get(name)); } catch { /* no receipt header */ }
console.log(`${paid.status}${receipt ? `: settled, tx ${receipt.transaction} on ${receipt.network}` : ': no settlement receipt'}`);
console.log((await paid.text()).slice(0, 1000));
process.exit(paid.ok ? 0 : 1);
