---
paths:
  - .env.sample
  - docker-compose.yaml
  - scripts/load-env.sh
---
`scripts/load-env.sh` reads the env file line by line for every root script, the deploy and the nightly backup, and
what it exports wins over the same line read by compose. A value may hold spaces and quotes, but not span lines. One
that needs compose's escapes inside double quotes (markup) is left to compose alone, like `CUSTOM_LINKS_HTML` and
`CUSTOM_SCRIPT_TAG`. `node --test scripts/env-and-restore.test.mjs` tries the reading.
