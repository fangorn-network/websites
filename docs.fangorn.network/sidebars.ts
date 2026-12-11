import type {SidebarsConfig} from '@docusaurus/plugin-content-docs';

// Front-loaded: start, then what you build with (guides), then exact shapes (reference), then how it works underneath.
const sidebars: SidebarsConfig = {
  docs: [
    {
      type: 'category',
      label: 'Get started',
      collapsible: false,
      items: ['intro', 'quickstart'],
    },
    {
      type: 'category',
      label: 'Guides',
      collapsible: false,
      items: [
        'guides/publish',
        'guides/views',
        'guides/pricing',
        'guides/discovery',
        'guides/read',
        'guides/private',
        'guides/own-index',
      ],
    },
    {
      type: 'category',
      label: 'Reference',
      items: [
        'reference/http',
        'reference/mcp',
        'reference/view-api',
        'reference/sdk',
        'reference/networks',
        'reference/limits',
      ],
    },
    {
      type: 'category',
      label: 'Protocol',
      items: [
        'protocol/data-model',
        'protocol/registry',
        'protocol/indexes',
        'protocol/sealing',
        'protocol/architecture',
        'protocol/papers',
      ],
    },
  ],
};

export default sidebars;
