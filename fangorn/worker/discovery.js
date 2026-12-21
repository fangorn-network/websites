// x402 discovery metadata for an app's paid routes: the `bazaar` extension of the x402 spec
// (https://docs.x402.org/extensions/bazaar), in the shape @x402/extensions' declareDiscoveryExtension builds.
// It names no facilitator: westmarch passes a route's description, serviceName and extensions into the 402 and on to
// whichever facilitator settles (CONFIG.x402.facilitator). One that keeps a discovery catalog lists the app after a
// paid call; one that doesn't ignores it. Tool descriptions and schemas are westmarch's own, at the version installed here.

import { BASE } from '@fangorn-network/westmarch/worker/mcp';

const SCHEMA = 'https://json-schema.org/draft/2020-12/schema';

// GET /search takes the MCP search tool's arguments, with `query` as `q`.
const { query: q, ...searchArgs } = BASE.search.inputSchema.properties;
const SEARCH_PARAMS = { q, ...searchArgs };

const mcp = (toolName, example) => {
  const tool = BASE[toolName] ?? { inputSchema: { type: 'object' } };
  return {
    info: { input: { type: 'mcp', toolName, ...(tool.description && { description: tool.description }), transport: 'streamable-http', inputSchema: tool.inputSchema, ...(example && { example }) } },
    schema: {
      $schema: SCHEMA, type: 'object', required: ['input'],
      properties: {
        input: {
          type: 'object', required: ['type', 'toolName', 'inputSchema'], additionalProperties: false,
          properties: {
            type: { type: 'string', const: 'mcp' }, toolName: { type: 'string' },
            ...(tool.description && { description: { type: 'string' } }),
            transport: { type: 'string', enum: ['streamable-http'] }, inputSchema: { type: 'object' },
            ...(example && { example: { type: 'object' } }),
          },
        },
      },
    },
  };
};

const query = (queryParams, properties = {}) => ({
  info: { input: { type: 'http', method: 'GET', ...(queryParams && { queryParams }) } },
  schema: {
    $schema: SCHEMA, type: 'object', required: ['input'],
    properties: {
      input: {
        type: 'object', required: ['type', 'method'], additionalProperties: false,
        properties: { type: { type: 'string', const: 'http' }, method: { type: 'string', enum: ['GET', 'HEAD', 'DELETE'] }, queryParams: { type: 'object', properties } },
      },
    },
  },
});

/** The bazaar extension for one priced route ("GET /search", "POST /mcp/*", …), or null for a route it can't describe. */
export function bazaarOf(route, { example } = {}) {
  if (route === 'GET /search') return query(example ? { q: example } : null, SEARCH_PARAMS);
  if (route === 'GET /view.json' || route === 'GET /file/*') return query(null);
  if (route === 'POST /mcp' || route === 'POST /mcp/*') return mcp('search', example && { query: example });
  const tool = /^POST \/mcp\/([a-z0-9_-]+)$/.exec(route)?.[1];
  return tool ? mcp(tool, tool === 'search' && example ? { query: example } : undefined) : null;
}

/** A first example query from an app's description: the first "…" after "e.g.", if any. */
export const exampleOf = (text) => /e\.g\.[^"“]*["“]([^"”]{3,80})["”]/i.exec(text ?? '')?.[1];

/**
 * x402 routes { "METHOD /path": "$price" } → the same routes as objects carrying what a payer and a discovery catalog
 * read: the app's title (serviceName), its description, and the bazaar extension.
 */
export function describeRoutes(routes, { title, description } = {}) {
  if (!routes) return routes;
  const text = description ? String(description).slice(0, 500) : undefined, example = exampleOf(description);
  return Object.fromEntries(Object.entries(routes).map(([route, price]) => {
    const bazaar = bazaarOf(route, { example });
    return [route, { price, ...(title && { serviceName: String(title).slice(0, 100) }), ...(text && { description: text }), ...(bazaar && { extensions: { bazaar } }) }];
  }));
}
