---
paths:
  - server/src/modules/v1/**
  - server/src/modules/alarm/**
  - server/src/modules/device-protocol/**
  - shared-types/src/v1/**
  - firmware/src_hwtype/**
  - firmware/src/**
---
AI assistants work with an account over MCP and know only what `server/src/modules/v1/mcp/` gives them. A new feature,
route, setting, alarm, stage, socket role or device type, and any change to how a device regulates, goes there in the
same PR: the tool's code and description, and the guide text in `guide.ts` (`instructions` too, where it changes how to
begin). A new route also goes into `server/test/support/mcp-coverage.ts`, under the tool that uses it or under the
reason it stays out; `mcp.spec.ts` fails until it does. No test compares the guide with what a device does: check the
topics `basics`, `climate_control`, `sockets` and `troubleshooting`, and for a plug, fan or light the notes on its
settings (`settings.ts`). A tool that can do a new kind of thing is named where the person allows it: `writeSays` and
the help `assistantAccess` in the webapp's catalogues. Why it is built this way: ADR 0010.
