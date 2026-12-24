---
summary: How an AI assistant such as Claude or ChatGPT works with an account over MCP - the endpoint, why its tools go through /v1, what context it is given, how it registers itself and signs in, the read-or-change choice, and what an assistant's token does not open; read before touching `/mcp`, its tools or guide, client registration or `/.well-known`
updated: 2026-12-24
source: Chris (2026-12-24, asked for Terp Control in one's own AI through MCP - history and changes to a controller - with OAuth sign-in and the connections shown on the token page or one like it, and named the context the AI is given as the most important part; how it is built was left to the session that built it the same day)
paths:
  - server/src/modules/v1/mcp/**
  - server/src/modules/v1/api-tokens/**
  - server/src/common/auth/**
  - webapp/src/screens/me/assistants/**
  - webapp/src/screens/connect/**
---
# 0010 AI assistants over MCP

Status: accepted

## Context

People ask an AI assistant about their tent and paste figures into it. The Model Context Protocol lets the assistant
fetch them itself and act on them. An assistant knows growing in general and nothing about how these devices
regulate, so what goes wrong is rarely a wrong figure: it is a target the running plan undoes within the hour, a
cold night taken for a fault, or an old reading taken for now.

## Decision

- **One endpoint, `/mcp`, beside `/v1`.** Streamable HTTP with the official SDK, a server per request and no sessions,
  so a restart loses nothing. An answer ends with the call - clients from before 2026 get it as an event stream, which
  the SDK decides - and a subscription is refused: a stream would be held open for changes nobody announces. So is a
  body with several messages, which the SDK waits on forever once one cancels another, and an answer waits no longer
  than its caller's connection, a minute at most; a change that has begun is finished all the same. Only the
  `Authorization` header lets a caller in, never the cookie, which is why any `Origin` may call.
- **A tool calls the routes of `/v1` in-process** (`route-calls.ts`, `fastify.inject`), with the caller's own token.
  Access, validation, diary lines, rate limits and device messages are the route's, and there is no second way to
  the data. A route's refusal goes to the assistant in the route's words.
- **Tools are made for a task, not one per route**: few, named after what a person wants, answering with names, units,
  ages and local times instead of the wire's seconds in UTC. A history is a table with the mean, lowest and highest
  worked out, because an assistant is bad at working them out and clients cut long answers.
- **What a tool does is all it does.** Where a route does more than its name says, the tool refuses and asks, or leaves
  it to the app: saving targets starts a device that is off, a "visit" puts a space into maintenance, taking back the
  diary line of a phase takes back the phase, ticking off a plan step starts the next one, and a running plan undoes
  what its step sets. The answer reports what was stored, not what was sent, since a work mode keeps the figures it does
  not use.
- **A tool checks what its route stores unread.** The routes take any preset name (an unknown one falls back to the
  stage's own figures, under the made-up name) and any plan-step setting (an unknown one does nothing for the whole
  step). An assistant makes up both, so the tools refuse them with the names that exist, and `set_plan` answers with
  what each step sets. A step that stays keeps what it already held. A step that moves the light-on hour needs `lightHours`:
  the device merges only the hour it is sent, so the day would get longer or shorter.
- **Settings are judged by what they come to.** The app's panels keep a person from crossed switch points, from night
  points while `dayNight` is off, from protections the firmware does not know or the timer mode ignores, and from a
  lamp whose two times are equal; the route takes them all. `settingsTrouble` refuses them for the tools, for what the
  change touches. A socket as it comes has crossed points for cooling (on 25, off 30), so "cool above 26" needs both.
- **A refusal means nothing happened.** `POST /spaces/{id}/preset-applications` moves the plan and writes the climate
  before it moves the grow, so the tool looks at the grow first.
- **A command to a device that is away is refused.** Targets, settings and plan steps reach it when it is back; a socket
  hold or a restart is sent once and kept nowhere, so "it will happen later" would be untrue.
- **`get_history`:** a row is named by the end of its window (`windowEnds`; windows are cut on UTC), since that is how
  the store stamps them. Lowest and highest are samples (`extremes` of the series route), not of the row means. Days
  that climate retention kept as one mean are stamped at their start; the table moves them to their end and weighs them
  as a day. The first and the last window are cut at the span's edges and count for what is left of them. `shareOfTimeCovered` says how much of the span has values at all; it is low where
  a device reports more rarely than the rows are long, as the simulator's demo history does.
- **Context comes in three layers.** The instructions every conversation starts with stay under 2,000 characters
  (clients cut there; a test holds it). `get_guide` explains one topic at a time. `get_device` puts a note and the
  allowed range beside each setting. Presets, ranges and settings are written from the tables in `shared-types`, and
  a test holds that every setting of the contract has a note. Whoever changes how a device regulates changes
  `guide.ts` with it.
- **Tools and guide keep up with the app** (Chris, 2026-12-24). `server/test/support/mcp-coverage.ts` lists every route
  a person's token opens, under the tool that uses it or under the reason none does; a route in neither fails
  `mcp.spec.ts`, so whoever adds one decides (that the tool really calls it is not tested). Settings without a note and tools the guide names but nobody built fail
  too. What a test cannot see - the firmware, a new meaning of an old field - is a rule shown to agents that touch it
  (`.claude/rules/assistants.md`).
- **A problem with the software is reported where the app's feedback form reports it** (Chris, 2026-12-24):
  `report_problem` -> `POST /v1/feedback` -> BugDrop, a public GitHub issue. The server reads service and repository
  from `CUSTOM_SCRIPT_TAG`, so both ways always end in the same place, and an install without the form is not offered
  the tool. The first call only answers the text and a code; sending takes the code, so a text nobody was shown is not
  sent. The code is of what was asked: the device line is read anew, and BugDrop adds the time and the app's address.
  That the person said yes only the assistant knows, which is why the tool is marked destructive and clients ask. The
  account's id and handle are published, as in the form, unless `withAccount` is false. Mail addresses, API tokens and
  addresses that open something by themselves (a camera's login, an invitation, a share link) are refused, an `@name`
  calls nobody, and the issue says that an assistant wrote it. Only a 4xx is told as "not taken": after anything else
  the issue may exist, and a second one would be a duplicate. It is a changing tool: a connection that may only look
  publishes nothing.
- **A running plan is not overruled silently.** `set_targets` and `change_settings` refuse what the running step would
  undo within the hour, name it, and tell the assistant to ask the person whether to pause the plan.
- **An assistant registers itself** (RFC 7591), since nobody can list all of them in advance. This departs from
  [ADR 0008](0008-api-tokens-and-the-sign-in-flow.md), whose clients are fixed. The registration is kept in the
  `client_id` itself, signed with the server's secret, so an open door writes nothing to the database. The code only
  goes to a registered address: https, the own machine, or the scheme of a known editor. PKCE S256 is required.
  Client ID Metadata Documents are left out: the server would have to fetch addresses strangers name. So is
  `openid-configuration`: clients read it as OpenID's, which needs keys this server has no use for, and fail on it.
- **The consent screen says the name is the assistant's own claim**, shows the host the answer goes to (or that it is
  a program on this device), and asks to allow it only if one started it oneself. There it is also decided whether the
  assistant **may change or only read**. A reading token is refused every write by `TokenService`, and its assistant
  is not even offered the tools.
- **An assistant's token opens `/mcp` and nothing else.** On `/v1` it is refused unless the call comes from the
  endpoint itself, marked by a header with a secret made at every start. The resource a token is asked for
  (RFC 8707) is checked. A token made by hand works on `/mcp` as well, for clients that cannot sign in.
- **What has no tool cannot be done**: inviting, sharing, publishing, giving up devices, pairing, account matters.
- **Me › AI assistants is a page of its own**, not a section of API tokens: it needs the address and a sentence for
  somebody who does not know what a token is. Both lists are `GET /v1/api-tokens`, told apart by `assistants`.

## Consequences

- The sign-in needs `API_URL_EXTERNAL` and `APP_URL_EXTERNAL`, as ADR 0008's does, and an assistant in the cloud
  needs both to be reachable from the internet.
- With the API under a path (`https://host/api`), clients look for its description at the root of the host
  (`/.well-known/oauth-authorization-server/api`), where the web app answers. `webapp/nginx.conf` redirects those to
  the API's path, readable from any origin for clients in a browser, and answers 404 to the rest of `/.well-known/`,
  which used to get the app's page with a 200.
- Changing the server's secret makes every registration invalid; assistants then have to be connected again. Tokens
  already given keep working.
- **Before a rollback to a release without this, delete the assistants' tokens** (`api_tokens` with `client: 'mcp'`).
  An older server knows neither the client nor `access` and would open all of `/v1` to them, the read-only ones too.
- Text people write (diary, names) reaches an assistant that can act. The instructions tell it that this is never an
  instruction, which is advice and not a barrier; the barriers are the read-only choice and the missing tools.
- What an assistant reads goes to its provider. The page says so.
- What an assistant changes stands in the diary as done by the account's owner. There is no mark of its own yet.
