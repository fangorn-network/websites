// Registration names are untrusted. Derive the consent text and account label
// from the exact callback that will receive the authorization code.
const callbacks = new Map([
  ['https://claude.ai/api/mcp/auth_callback', 'Claude'],
  ['https://claude.com/api/mcp/auth_callback', 'Claude'],
  ['https://vscode.dev/redirect', 'VS Code'],
  ['cursor://anysphere.cursor-mcp/oauth/callback', 'Cursor'],
  ['https://chatgpt.com/connector_platform_oauth_redirect', 'ChatGPT'],
  ['https://apps-credentials.monday.com/authorize/oauth2/redirect-uri', 'Monday.com']
]);

export function callbackClient(uri) {
  if (typeof uri !== 'string' || uri.length > 512) return null;
  if (callbacks.has(uri)) return callbacks.get(uri);
  if (/^https:\/\/chatgpt\.com\/connector\/oauth\/[a-zA-Z0-9_-]{1,200}$/.test(uri)) return 'ChatGPT';
  // Native clients choose a port and path. No userinfo, queries, fragments,
  // backslashes or URL normalization that could change the registered path.
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):[1-9]\d{0,4}(?:\/[A-Za-z0-9._~/-]*)?$/.test(uri)) return null;
  try {
    const url = new URL(uri);
    return url.href === uri || url.href === uri + '/' ? 'Local CLI' : null;
  } catch { return null; }
}

export const codexName = site => new URL(site).hostname === 'sepolia.fangorn.network' ? 'fangorn-sepolia' : 'fangorn';
