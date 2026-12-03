# msg hardening campaign

## Goal

Make `@orkestrel/msg` parse real-world `.eml` and `.msg` mail correctly and completely, at a cost linear in input size with a host-native constant, with its contract, tests, and guide aligned.

**Exit criterion.** Every row of § Claims is closed (implemented, repaired red-then-green, retained, or excluded with its reason), no finding stands above § Release bar, the § Performance bar holds in an interleaved comparison against d4b691f, and the release chain passes in a fresh clone of the accepted commit.

## Repositories

- `@orkestrel/msg`, https://github.com/orkestrel/msg: the package under hardening.
- `@orkestrel/codec`, https://github.com/orkestrel/codec: read for reuse; changed only when a row's fix belongs there.

## Governing skills

- `orkestrel-harden` governs every unit: the full hardening selection, with its research, contract, centralization, hardening, methods, document, and equivalence references.
- `orkestrel-falsify` governs the audit round on the integrated result.
- `orkestrel-matrix` governs any lifecycle or multi-axis rule a unit extracts.
- `orkestrel-publish` governs the release, which waits for the user's one-time code.

## Bounds

- Contract: the `@orkestrel/msg` core barrel, its types in `src/core/types.ts`, and `guides/msg.md`.
- Hosts: Node 22.12 or later and the browsers the `core` environment serves. The host's `TextDecoder` is a dependency the package does not own: the contract states what a decode does when the host lacks a label.
- Inputs are untrusted: every malformed input ends in a typed `MSGError` or a documented lossy result, never a raw `RangeError` or `TypeError`, a hang, or a superlinear cost.
- Out of bounds: writing `.eml`, sending mail, S/MIME and PGP, TNEF (`winmail.dat`) decoding, and rendering HTML.

## Claims

The row set is fixed at the design reconciliation (step 3 of `orkestrel-harden` § Execute the workflow). Each candidate row cites its evidence in the design evidence the round reads; the reconciliation marks each row implement, repair, retain, or exclude.

| Row | Capability | Evidence |
| --- | ---------- | -------- |
| R1 | `.eml` byte fidelity: 8bit and binary parts keep their exact bytes, and each text part decodes in its declared charset | D1, D2 |
| R2 | Charset coverage: every charset label the host decodes, WHATWG-conformant lossy UTF-8 | D7, D9 |
| R3 | MIME parameters: quoted values, RFC 2231 extended and continued values, RFC 2047 words in a value | D3, D4 |
| R4 | Address lists: RFC 5322 lists with quoted display names, groups, and comments | D6 |
| R5 | Enclosed messages: `message/rfc822` parts and embedded `.msg` attachments reachable from the result | D5 |
| R6 | Inline parts: a part with a `Content-ID` or an inline disposition and no name, and hidden `.msg` attachments | D8 |
| R7 | `.msg` HTML body: PidTagHtml decoded, and HTML recovered from PidTagRtfCompressed when no HTML property exists | fixture readings |
| R8 | `.msg` codepage: `PT_STRING8` values decode in the message's codepage when no `encoding` option is given | fixture readings |
| R9 | `.eml` cost: linear in input size at a host-native constant | cost probe |
| R10 | `.msg` cost: string, sector-chain, and table reads at the input limit | cost probe |
| R11 | Codec reuse: each local coding replaced by `@orkestrel/codec` or a host decoder where semantics match, each kept variant's difference proven | `guides/codec.md` |
| R12 | Burn at FAT and DIFAT boundaries: a burned file re-parses to the same fields at each allocation boundary | `burnCFB` source |

## Performance bar

The bar reads the cost probe's 4000000-byte input (5874266 `.eml` bytes) in an interleaved comparison with identical-side calibration (`orkestrel-harden` § Scripts, `interleave.ts`).

- `.eml` parse: at least 10 times faster than d4b691f. Reason: at the measured 4 MB/s, a 25 MB message, the common provider limit, takes about 6 seconds and about 2 GB of heap.
- `.msg` parse, burn, and the four fixtures: no slower than d4b691f beyond the calibrated identical-side spread.

## Release bar

A finding outside the claims blocks the release when it:

- loses or alters a byte or a character a well-formed RFC 5322, MIME, or MS-OXMSG input carries;
- lets malformed input throw anything but `MSGError`, hang, or cost superlinear time or memory;
- makes a public type, a guide sentence, or a TSDoc block false;
- slows a path the performance bar reads beyond its calibrated spread.

Every other finding enters § Deferrals.

## Stops

- Each seam takes one repair round and one fix round. Reopen trigger: a fix round that closes its findings without adding a mechanism. Otherwise the seam ends in one design question.
- The design round runs once, on one brief. Reopen trigger: the user's ruling.
- Cost work stops at the performance bar. Reopen trigger: a consumer reading over the bar.

## Deferrals

None recorded.

## Open decisions

None recorded.

## State

- d4b691f adopts scaffold 0.0.154 and test 0.0.54; the release chain passes in a fresh clone of d4b691f.

## Sequence

1. Design round: one subjective and one objective lane on one brief, blind to each other; reconcile into units, owned files, order, and the fixed row set.
2. Implement the units, each defect red then green, then consolidate.
3. Run a real consumer on a packed build.
4. One falsify round on the integrated result, then its fix round.
5. Final document pass, the tree-wide gates once, and the release chain in a fresh clone.
6. Release on the user's one-time code.

Next action: dispatch the design round.
