# Fangorn Website

https://fangorn.network

Account management on Base Sepolia (the SDK's `BaseSepoliaConfig`): fund a wallet,
create apps (claiming one pays its storage subscription), renew them and bind their
agent cards, and hand the same wallet to the CLI. Configuration is `VITE_`-prefixed env in
`.env.local` — see `.env.local.example` for every variable and what reads it.

> Vite inlines `VITE_*` at **build** time, so changing one needs a rebuild and
> redeploy, not just a restart. Deployed values are GitHub environment variables in ops, per environment
> (staging, production), which deploys the site (see the repo README).

### Checks

``` sh
pnpm build
node src/fangorn.test.mjs   # network is Base, app token id ↔ app id, meter clamping
```

## Sign in to MCP with Codex or ChatGPT

```sh
codex mcp add fangorn --url https://fangorn.network/mcp
codex mcp login fangorn
```

If adding the server opens the login flow, finish it there and skip the second command.
For an existing Codex entry, remove its bearer-token setting first. In ChatGPT, add
the same URL as a remote MCP server with OAuth and dynamic client registration.
Check the callback in the browser, sign in with Privy, and approve access.
Call `whoami` to check the connected wallet.

Approval gives the client the **Everything** preset, including private data,
publishing, managing views and paid actions. Each connection has its own named
entry under account tokens. Revoke it there to disable access and refresh.
Access tokens last up to one hour. Refresh rotates the credentials, with a
30-day limit from login. Reusing a rotated refresh token revokes the connection.
Existing manual bearer tokens and public registry
calls still work.

Deploy both the site and Worker with the `OAUTH` Durable Object binding and
v3 migration in `wrangler.jsonc`. The Worker uses existing Privy configuration.
The Worker accepts specific callbacks for ChatGPT, Claude, Cursor, VS Code and
loopback HTTP listeners (see `oauthClients.js`). For staging, use
`codex mcp login fangorn-sepolia` with `https://sepolia.fangorn.network/mcp`.

New public client IDs carry signed registration metadata. The Worker stores one
signing key in a Durable Object and limits registrations with `OAUTH_REGISTRATIONS`.
New named grants share an account Durable Object for immediate validation and
revocation across regions. Existing KV tokens continue to work and count toward
the same 20-token limit. Consent checks capacity before requesting a signer.
Local development uses `pnpm run local`, `http://localhost:8787/mcp` and Vite on port 5173.

## Publish a dataset through the hosted MCP

Call the hosted `publish` tool with `{"repo":"my-repo","file_bulk":{"format":"json-array"}}`.
Use the returned `uploadUrl` within 15 minutes. From the machine holding the file, send its contents directly:

```sh
curl --fail-with-body --upload-file records.json "$uploadUrl"
```

The URL authorizes one import into the selected repo. Keep it private. The file can be a JSON array of
`{id,type,payload}` records or an object containing a `records` array, up to 8 MiB. Optional `app` and
`pin` arguments belong on the MCP call. File contents never need to enter the agent's prompt.

Each group of up to 500 records goes through ordinary metered publishing after the previous group succeeds.
The response reports the confirmed count and transaction hashes. A quota refusal stops the import and reports
the completed portion. Past the included allowance, bulk imports are charged to the wallet, within its monthly limit. For a lost response, GET the same
URL to check progress. Receipts remain available for 24 hours after the upload deadline. Check the repo
before resubmitting any batch whose outcome is uncertain.

## Letting apps publish for people (`#/connect`, `worker/`)

An app (the slop store, any other) sends people to `#/connect?app=…&repos=…`. They sign in, allow it, and get a
token for the app. The app sends updates to `/api/sign` with that token; the Worker checks the repo and address and
signs with the person's wallet through Privy. Set up once, for Fangorn; apps need nothing.

Four values, all from the Privy dashboard. None of them is a wallet key.

| Privy dashboard | Name here | Where |
|---|---|---|
| App settings → API keys → **App ID** | `VITE_PRIVY_APP_ID` / `PRIVY_APP_ID` | `.env` / `wrangler.jsonc` vars (already set) |
| App settings → API keys → **App secret** | `PRIVY_APP_SECRET` | `npx wrangler secret put PRIVY_APP_SECRET` |
| Authorization keys → Create new key → **id** | `VITE_FANGORN_SIGNER_ID` | `.env` |
| Authorization keys → Create new key → **private key** (`wallet-auth:…`) | `PRIVY_PRIVATE_KEY` | `npx wrangler secret put PRIVY_PRIVATE_KEY` |

Optional: Policies → a policy allowing only `eth_signTypedData_v4` with domain `chainId` 84532 and
`verifyingContract` = the Data Registry; its id goes in `.env` as `VITE_FANGORN_SIGNER_POLICY_ID`.

Buying (the MCP `buy` tool, `worker/buy.js`) signs with the same key: an x402 `exact` payment, which is
`eth_signTypedData_v4` of a USDC `TransferWithAuthorization` from the buyer's own wallet, for exactly the price the
seller's app asks (the agent passes `max_usd`, what the person agreed to; anything more is refused before signing).
If the signer has a policy, add a rule allowing `eth_signTypedData_v4` with `primaryType` `TransferWithAuthorization`
and domain `verifyingContract` = USDC on the payment network (Base `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`,
chain 8453; Base Sepolia `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, chain 84532). The buyer pays from the USDC in
that wallet; Fangorn holds none of it, and the facilitator pays the gas.

Then `npx vite build && npx wrangler deploy` (it creates the `GRANTS` KV namespace on the first deploy).
