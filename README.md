This repo contains the code for Fangorn's website and docs.

## Deploys

- **The site** (`fangorn/`, fangorn.network) is deployed by [ops](https://github.com/fangorn-network/ops) (`infra/`),
  which owns every environment. A push to the `staging` branch here deploys the site to **staging** (`sepolia.fangorn.network`)
  through ops (`.github/workflows/deploy-site.yml`); production gets a commit only when ops promotes what staging
  verified. Pull requests get a Workers Preview (`preview.yml`).
- **The docs** (`docs.fangorn.network/`) deploy from here on a merge to `main` (`deploy-docs.yml`).

## Build and deploy the docs by hand

``` SH
pnpm --filter docs-fangorn-network build
npx wrangler deploy -c docs.fangorn.network/wrangler.jsonc
```
