---
paths:
  - server/src/modules/v1/**
  - shared-types/src/v1/**
  - firmware/src_hwtype/**
  - firmware/src/**
---
AI assistants work with an account over MCP and know only what `server/src/modules/v1/mcp/` gives them. A new feature,
route, setting, alarm, stage, socket role or device type, and any change to how a device regulates, goes there in the
same PR: the tool's code and description, and the guide text in `guide.ts` (`instructions` too, where it changes how to
begin). A new route also goes into `server/test/support/mcp-coverage.ts`, under the tool that uses it or under the
reason it stays out; `mcp.spec.ts` fails until it does. No test reads the firmware: compare the guide's topics
`climate_control`, `sockets` and `troubleshooting` with what you changed. Why it is built this way: ADR 0010.
