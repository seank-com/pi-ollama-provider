# Native Ollama provider design

The extension owns model/config validation, Pi transcript conversion, native
Ollama streaming, tool-call mapping, transport bounds, cancellation, and the
provider-neutral intent policy boundary. It is independently useful without
other extensions. Observability owns auditing, intent policy, redaction, and tool
execution gating; those business rules are not duplicated here.

## Configuration and model identity

One protected `<project>/.pi/ollama-provider/config.json` snapshot is loaded per
runtime. JSON is strict: unknown/duplicate fields, unsupported versions, unsafe
paths/modes, wrong ownership, symlinks, identity changes, oversize config, and
invalid UTF-8 fail closed. Missing config registers no provider and makes no
network request. Windows is explicitly unsupported by this filesystem contract.

`baseUrl` is a normalized HTTP(S) origin with no credentials, path prefix, query,
or fragment. Only that configured origin is contacted; a Pi model's ambient
`baseUrl` cannot override it. At extension load and again when Pi reloads the extension, the provider reads
`/api/tags` from the configured origin and validates each tag through the same
bounded `/api/show`. An explicit `models` entry overrides that tag's display
name, context window, output tokens, and reasoning. Vision still comes only
from a verified show result. A missing or empty `models` object discovers tags
and does not require a per-tag edit. `/api/tags` uses the existing metadata
timeout and body bound. There is no poll. The installed host refreshes providers that supply `refreshModels` when the
model picker opens, when `/model` does not already have an exact cached match,
and when `ModelRuntime.refresh` runs with network allowed. That hook re-reads
tags and show, then replaces both the registered models and the stream
metadata. An exact `/model provider/id` match does not refresh. `model_select`
does not refresh. `/reload` still re-runs extension load. There is no poll.
Completion/tools capabilities and one compatible
context-length value are required; reasoning additionally requires thinking.
Invalid/mismatching models are rejected. Transport-unavailable models retain
the existing explicit unverified status instead of pretending metadata passed.
The provider never installs models, accepts an ambient alias, or supplies a
second Pi runtime. Its required registration key `unused` is never transmitted.

## Modes and payload callback semantics

Schema v1 adds `mode: standalone | require-observability`, defaulting to
`standalone`. A validated factory override takes precedence and is captured as
an immutable runtime choice. Private wrappers can require strict behavior while
leaving public configuration intact. Both entries must not be loaded together.

Each turn builds an ordinary validated native request from its configured model
and current transcript. In standalone mode, an absent callback uses that body.
A supplied `onPayload` executes exactly once, is awaited, and follows Pi's
semantics: undefined keeps the possibly mutated body; a usable object replaces
it. Null, non-callable callbacks, throws/rejections, malformed shapes, changed
model/context/truncation bounds, or unserializable bodies fail with
`PAYLOAD_REJECTED`; no unprocessed fallback is sent.

Strict mode additionally requires compatible live policy readiness and a
callback on every content-bearing Pi request, including compaction. Absence of
policy yields `OBSERVABILITY_UNAVAILABLE`; absence of callback yields
`PAYLOAD_HOOK_UNAVAILABLE`. Readiness is checked before the hook and again before
HTTP, preventing a revoked capability from authorizing egress after a pending
callback. `/api/show` startup checks contain model identity, not Pi conversation
content, and are outside this callback contract.

Stock Pi 0.87.1 omits its compaction callback and strict compaction refuses
before network traffic. The existing patched artifact forwards the callback and
passes strict redacted compaction. Standalone compaction succeeds on both. Host
capability must be verified independently; extraction does not fix the upstream
defect or relax private assembly policy.

## Small optional integration

The consumer keeps only the structural v1 policy interface and wire identifiers
for `pi-observability:v1:capability-request` / `...:capability-reply`, checked
against the owner's packed contract. A synchronous event-bus query resolves
readiness, `sanitizeIntent`, and `redactRecovery`. Missing, incompatible,
unready, malformed, or duplicate responders grant no capability. The reply
listener is removed immediately. No optional npm peer, module singleton, or
sibling source lookup acts as discovery.

The extension reevaluates at session readiness and queries the active service
for requests. Session shutdown aborts its owned streams and invalidates future
use of their lifecycle signal; a replacement start gets a fresh controller.
Captured policy generations are checked by the owner. Supplied hooks have no
signal in Pi's API, so their asynchronous work cannot be forcibly cancelled;
retired turns discard late results and cannot send requests or emit late events.

## Conversion and streaming

The provider registers as `ollama` with API identifier `pi-ollama-chat`. The
call ID prefix remains `ollama_`, and native wire shapes are unchanged. This
pre-release API identifier replaces the earlier monorepo identifier without an
alias; rebuild consumers together. Existing session files are not rewritten.
Transcript normalization folds current system
sections/tools and mid-conversation tool changes. Native messages preserve
system/user/assistant/tool roles, separate thinking, historical tool IDs/names,
and object arguments. JSON-schema tools are preserved. A verified `/api/show` that lists `vision` advertises image input and forwards
Pi user and tool-result image bytes on the native `images` array. Text-only and
unverified models keep the existing image-omission marker and do not send those
bytes. Other unsupported modalities fail. Image bytes are not written to logs.
Thinking resolves from validated Pi level mappings; configured context windows
are always sent as `options.num_ctx`, with `truncate:false`.

Every turn has exactly one terminal event and sink end. Failed/aborted turns
remove partial executable calls from their terminal message. Tool IDs are
provider-minted and unique, independent of server IDs. Arguments must decode to
plain objects; malformed NDJSON/tool calls, missing done frames, and ghost output
produce deterministic errors. Usage counts describe the main request only.
Overflow messages preserve the phrase recognized by the selected Pi host.

HTTP redirects are manual refusals and never followed. Metadata bodies are
bounded at 4 MiB, error bodies at 64 KiB, and decoded stream lines at
8 * 1024 * 1024 code units. These are current transport/memory caps;
measurement and explicit owner approval for the chosen values are not established
by this design. Their presence is not retrospective justification. The configured
idle watchdog starts before fetch,
covers model load/queueing and response gaps, and resets on byte arrival.
Pi's own HTTP header/body timeout can also fire and remains separately classified.
Parent cancellation aborts fetch, cancels owned readers, and retires pending
payload/response callbacks. Observational response-hook failure does not replace
the request or cause retry fallback.

## Intent policy ownership

The provider returns parsed tool calls without filling missing intent. It does
not make auxiliary explanation requests, retry calls, or record recovery outcomes.
pi-observability owns one corrective tool-call retry at the awaited message-end
boundary. It uses the same registered provider through Pi's model registry,
with its own redacted payload callback and parent-owned cancellation. The provider
handles that request as an ordinary request; strict mode still requires a live
policy and a payload callback. The retry must repeat the original tool and
arguments, adding only intent. Observability validates, audits, strips intent,
and gates execution; failure leaves the held call blocked.

The old recovery module and outcome constant are removed from this pre-release
package. Rebuild companions together. Ordinary standalone tools still require
no observability policy or intent.

## Restrictions register

Review this inventory in every PR against source, tests and selected host behavior.
Values are current facts, not approval. Component/fixture maintainers own fixed
values; project configuration owns documented overrides. Missing evidence stays
explicit, and additional encountered restrictions must be surfaced in review.

| Restriction | Why (what failure does it prevent) |
| --- | --- |
| Metadata timeout 5,000 ms and stream-idle timeout 900,000 ms by default; `timeouts.metadataMs`/`streamIdleMs` override. Location: `src/config.ts`, `src/client.ts`. | Abort configured metadata waits or gaps in response bytes, including load/queue time. Specific numeric necessity and owner approval are not established; platform HTTP deadlines remain separate. |
| Configuration size 64 KiB, metadata body 4 MiB, error body 64 KiB and NDJSON line 8,388,608 UTF-16 units. Location: `src/config.ts`, `src/client.ts`, `src/stream.ts`. | Rejects oversized input/response frames. This bounds accepted data; measurements and explicit approval supporting these values are not established. |
| Image input is advertised only when a verified `/api/show` lists `vision`. Location: `src/models.ts`, `src/convert.ts`. | Stops a text-only or unverified model from being offered images, and stops image bytes from being sent or logged for those models. Approved by the owner request in group message 1994. |
| Error detail 500 characters, unwrap depth 3. Location: `src/errors.ts`; fixed component values. | Limits diagnostic rendering/traversal, potentially losing detail. The precise values' rationale and approval are not established. |
| Protected strict configuration, exact origin/model validation, redirect refusal and capability/payload-callback gating in strict mode. Locations: configuration/client/extension code and modes above. | Enforces the described model/egress contract, not an inferred hostile same-account boundary. Existing filesystem modes, aliases and validation exclusions still need their specific approval evidence mapped; this table is not that authority. |
| `scripts/test.ts` default child 120,000 ms; package/integration outer 60,000 ms; fixture pack/install/typecheck/probe 30,000 ms; HTTP/stream cases 10,000 ms or 20,000 ms. | These are current functional-test execution budgets and can fail slow runs. Test maintainers own them; explicit owner approval for these values is not established. No production timeout is selected by them. |
| Publication content matching uses the README registry rules. Location: `scripts/check-private-terms.ts`; registry paths are configurable with `PRIVATE_TERMS_FILE`/`PRIVATE_SECRETS_FILE`. | Rejects matching private terms and credential values. Matching-policy approval is separate from revision selection and capture bounds. |
| Existing-branch publication scans exclude `origin/main` ancestry; new branches exclude known remote history. Location: `.githooks/pre-push`. | Approved correction in PR #6 prevents already-published main from blocking clean feature updates without disabling feature message/added-line checks. |
| Publication scanner Git-output capture is 256 MiB. Location: `scripts/check-private-terms.ts`; fixed by scanner maintainers. | Can reject large captured Git output. Specific necessity and explicit approval are not established by the other publication rules. |

## Package and validation boundary

`dist/index.js` is the explicit default entry. The root exports
`createOllamaExtension` for strict wrappers; pure `/contract` exports protocol
types/identifiers without activation. ESM runtime imports are rewritten to `.js`,
and declarations ship alongside them. Only actual Pi host imports are `*` peers;
the test host is separately pinned at 0.87.1. There are no production libraries
or companion-extension dependencies.

Unit tests pin conversion, metadata, callbacks, streaming, cancellation, and
strict policy readiness with injected fixtures. Real host checks pin transcript helpers,
schemas, overflow recognition, and event consumers. Packed standalone tests use
real Pi tools and compaction with no observability installation. Explicit packed
composition tests use separate module roots and the actual owner, both load
orders, processed-payload egress, owner-requested recovery through the provider,
teardown, and strict compaction behavior. These checks verify the provider's
handoff through public contracts, not observability's intent acceptance rules or
rejection classifications. Injected capability fixtures fail if the provider
invokes owner sanitization or recovery-payload operations. Observability owns
its policy tests; private assembly tests own the full selected-component
composition and execution-gating scenarios.
