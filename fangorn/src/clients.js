// Landing page setup and manual bearer instructions for the New token dialog.
import { codexName } from '../oauthClients';
import { DEFAULT_NET } from './fangorn';

// This build's site: where it's served from. On a dev server (localhost) that's the deployed site of the build's
// network: sepolia.fangorn.network for Base Sepolia, fangorn.network for Base. `npm run local`: the local Worker.
export const DEPLOYED = DEFAULT_NET === 'base' ? 'https://fangorn.network' : 'https://sepolia.fangorn.network';
const LOCAL = import.meta.env?.VITE_LOCAL_MOCKS === '1';
const here = typeof location === 'undefined' ? null : location;
export const SITE = LOCAL ? 'http://localhost:8787' : !here || /^(localhost|127\.0\.0\.1)$/.test(here.hostname) ? DEPLOYED : here.origin;
export const SITE_MCP = `${SITE}/mcp`;
// The name the server is added under. The testnet site's differs, so an agent can have both.
const NAME = codexName(SITE);

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const pretty = (v) => JSON.stringify(v, null, 2);

/**
 * [{ key, name, mark?, how, block(url, token?) → text to copy, token? }]. `how`: where the block goes, one line.
 * `oauth`: sign-in instructions and optional terminal command for publishing.
 * `token: false`: no way to give it a bearer, so the token dialog leaves it out.
 */
export const CLIENTS = [
  { key: 'claude-code', name: 'Claude Code', mark: 'claude', how: 'Run this in your terminal.',
    oauth: { how: 'Then sign in from your terminal or use /mcp in Claude Code.', command: `claude mcp login ${NAME}` },
    block: (url, t) => `claude mcp add --transport http ${NAME} ${url}${t ? ` \\\n  --header "Authorization: Bearer ${t}"` : ''}` },
  { key: 'claude', name: 'Claude', mark: 'claude', token: false, how: 'In Claude, add this address as a custom connector. If prompted, signing in grants full account access.',
    oauth: { how: 'In Claude, add this URL as a custom connector in Settings → Connectors, then choose Connect.' },
    block: (url) => url },
  { key: 'codex', name: 'Codex', how: 'Run this in your terminal.',
    oauth: { how: 'If sign-in doesn’t start, run this and open the link it prints.', command: `codex mcp login ${NAME}` },
    block: (url, t) => (t ? `export FANGORN_TOKEN=${t}\ncodex mcp add ${NAME} --url ${url} --bearer-token-env-var FANGORN_TOKEN` : `codex mcp add ${NAME} --url ${url}`) },
  { key: 'cursor', name: 'Cursor', mark: 'cursor', how: 'Add this to ~/.cursor/mcp.json.',
    block: (url, t) => pretty({ mcpServers: { [NAME]: { url, ...(t && { headers: auth(t) }) } } }) },
  { key: 'vscode', name: 'VS Code', mark: 'githubcopilot', how: 'Run this in your terminal, then use it from Copilot’s agent mode.',
    block: (url, t) => `code --add-mcp '${JSON.stringify({ name: NAME, type: 'http', url, ...(t && { headers: auth(t) }) })}'` },
  { key: 'gemini', name: 'Gemini CLI', mark: 'googlegemini', how: 'Run this in your terminal.',
    block: (url, t) => `gemini mcp add --transport http ${NAME} ${url}${t ? ` \\\n  --header "Authorization: Bearer ${t}"` : ''}` },
  { key: 'windsurf', name: 'Windsurf', mark: 'windsurf', how: 'Add this to ~/.codeium/windsurf/mcp_config.json.',
    block: (url, t) => pretty({ mcpServers: { [NAME]: { serverUrl: url, ...(t && { headers: auth(t) }) } } }) },
  { key: 'cline', name: 'Cline', mark: 'cline', how: 'In Cline: MCP Servers, Configure. Add this to cline_mcp_settings.json.',
    block: (url, t) => pretty({ mcpServers: { [NAME]: { type: 'streamableHttp', url, ...(t && { headers: auth(t) }) } } }) },
  { key: 'opencode', name: 'opencode', mark: 'opencode', how: 'Add this to opencode.json.',
    block: (url, t) => pretty({ mcp: { [NAME]: { type: 'remote', url, ...(t && { headers: auth(t) }) } } }) },
  { key: 'other', name: 'Other', mark: 'modelcontextprotocol', how: 'Any MCP client: add this as a remote (streamable HTTP) server.',
    block: (url, t) => (t ? `Server   ${url}\nHeader   Authorization: Bearer ${t}` : url) },
];
