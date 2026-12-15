// x402 discovery metadata for an app's paid routes: the `bazaar` extension of the x402 spec
// (https://docs.x402.org/extensions/bazaar), in the shape @x402/extensions' declareDiscoveryExtension builds.
// It names no facilitator: westmarch passes a route's description, serviceName and extensions into the 402 and on to
// whichever facilitator settles (CONFIG.x402.facilitator). One that keeps a discovery catalog lists the app after a
// paid call; one that doesn't ignores it.

const SCHEMA = 'https://json-schema.org/draft/2020-12/schema';

// westmarch's MCP search tool (src/indexer/mcp.js BASE.search), as agents see it in tools/list.
const SEARCH_INPUT = {
  type: 'object', required: ['query'], properties: {
    query: { type: 'string', description: 'What to look for, in your own words' },
    type: { type: 'string', description: 'Only records of this type' },
    k: { type: 'integer', minimum: 1, maximum: 50, description: 'How many results (default 10)' },
  },
};
const TOOLS = {
  search: { description: 'Find records by meaning and full-text relevance.', inputSchema: SEARCH_INPUT },
  get: {
    description: "One record's current version, with its provenance.",
    inputSchema: { type: 'object', required: ['publisher', 'repo', 'id'], properties: { publisher: { type: 'string' }, repo: { type: 'string' }, id: { type: 'string' } } },
  },
};

const mcp = (toolName, example) => {
  const tool = TOOLS[toolName] ?? { inputSchema: { type: 'object' } };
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
  if (route === 'GET /search') return query(example ? { q: example } : null, { q: { type: 'string' }, k: { type: 'integer' }, type: { type: 'string' } });
  if (route === 'GET /view.json') return query(null);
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
