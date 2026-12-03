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
- Hosts: Node 22.18 or later (R18) and the browsers the `core` environment serves. The host's `TextDecoder` is a dependency the package does not own: the contract states what a decode does when the host lacks a label.
- Inputs are untrusted: every malformed input ends in a typed `MSGError` or a documented lossy result, never a raw `RangeError` or `TypeError`, a hang, or a superlinear cost.
- Out of bounds: writing `.eml`, sending mail, S/MIME and PGP, TNEF (`winmail.dat`) decoding, and parsing, sanitizing, or serializing HTML, which `@orkestrel/html` owns; msg owns the projections of a message onto html's AST and out through html's sanitize floor.

## Claims

The row set is fixed at the design reconciliation (2026-12-03, lanes `design-subjective` and `design-objective`, reports reconciled against the readings in `tmp/units/design-evidence.md` § Design-question readings). Each row names its ruling and the unit that carries it.

| Row | Capability | Ruling | Unit | Evidence |
| --- | ---------- | ------ | ---- | -------- |
| R1 | `.eml` byte fidelity: 8bit and binary parts keep their exact bytes, and each text part decodes in its declared charset | repair | U1 | D1, D2 |
| R2 | Charset coverage: every charset label the host decodes, WHATWG-conformant lossy UTF-8 | repair | U1 | D7, D9 |
| R3 | MIME parameters: quoted values, RFC 2231 extended and continued values, RFC 2047 words in a value | repair, continuations in | U2 | D3, D4 |
| R4 | Address lists: RFC 5322 lists with quoted display names, groups, and comments | repair, groups in | U2 | D6 |
| R5 | Enclosed messages: `message/rfc822` parts and embedded `.msg` attachments reachable from the result | implement | U3, U4 | D5 |
| R6 | Inline parts: a part with a `Content-ID` or an inline disposition and no name, and hidden `.msg` attachments | implement | U3, U4 | D8 |
| R7 | `.msg` HTML body: PidTagHtml decoded, and HTML recovered from PidTagRtfCompressed when no HTML property exists | implement, RTF arm in | U4, U5 | Q2: every fixture's RTF carries `\fromhtml1` |
| R8 | `.msg` codepage: `PT_STRING8` values decode in the message's codepage when no `encoding` option is given | implement | U4 | fixture readings, Q7 |
| R9 | `.eml` cost: linear in input size at a host-native constant | repair | U1, U2 | cost probe |
| R10 | `.msg` cost: string, sector-chain, and table reads at the input limit | repair | U1, U4 | cost probe, Q3 |
| R11 | Codec reuse: each local coding replaced by `@orkestrel/codec` or a host decoder where semantics match, each kept variant's difference proven | repair | U1 | `guides/codec.md`, Q9, base64 reading |
| R12 | Burn at FAT and DIFAT boundaries: a burned file re-parses to the same fields at each allocation boundary | repair: the existing test cannot fail | U6 | `burnCFB` source |
| R13 | A header without parameters keeps its whole value: `Subject: Minutes; draft two` reads `Minutes; draft two` (F1) | repair | U2 | questions2 probe |
| R14 | Named properties: the string-or-numeric kind reads from the kind bit, so an odd numeric id such as `appointmentStart` (0x820D) resolves (D10); a file-supplied name never keys a field (F2: a name `attachments` throws a raw `TypeError`) | repair | U4 | questions2 probe, MS-OXMSG § 2.2.3.1.2 |
| R15 | `parseMIMEPart` refuses a `depth` that is not a non-negative safe integer with `MSGError` `RANGE` (F5) | repair | U1 | source reading |
| R16 | Test placement: each test file mirrors its source file, with no duplicate case | repair | U0 | discovery census |
| R17 | Guide truth: no false sentence in `guides/msg.md`, the README, or a TSDoc block (F4) | repair | U8 | source reading |
| R18 | Host floor: `engines.node` reads `>=22.18.0`, the floor of the runtime dependency `@orkestrel/contract` 0.0.28 and scaffold's `DEFAULT_ENGINES`; msg, codec 0.0.14, and html 0.0.20 declare `>=22.12.0` | repair | U8 | installed manifests, 2026-12-03 |

### Design rulings

- **Host decoder.** The host `TextDecoder` is acceptable in `core`: codec already constructs one when it is imported, and the core project's type library declares it. `decodeText(bytes, label)` returns `undefined` when the host refuses the label. A MIME part or header block with no charset, or with a refused one, decodes as strict UTF-8 when `isUTF8` holds and as `windows-1252` otherwise. `MSGOptions.encoding` names any WHATWG label, and a refused label raises `MSGError` `UNSUPPORTED` at construction.
- **WHATWG labels.** `iso-8859-1`, `latin1`, and `us-ascii` decode as `windows-1252`, per the Encoding Standard.
- **Bodies.** `MIMEPart.body` is a view over the bytes `parseMIMEPart` received, for every part, multipart containers included. `EmailAttachment.bytes` is a copy, so no result aliases the caller's input.
- **Line endings.** Text keeps the line endings the source carries; the release bar forbids altering a character.
- **Base64.** `decodeMIMEBase64` stays local: RFC 2045 § 6.8 requires ignoring characters outside the alphabet, which codec's strict `decodeBase64` refuses. It walks the bytes once, reads each value from `MIME_BASE64_VALUES`, skips a byte outside the alphabet, stops at the first `=`, and drops a one-character tail. Over 200,000 generated inputs it answers the bytes of the earlier strip-then-`atob` form, and on a 4 MB wrapped body it reads 21.11 ms against 37.53 ms for that form (`tmp/probes/b64diff.ts`, 2026-12-03, Node 22.23.4).
- **Fix-round rulings (2026-12-03).** `decodeMIMEText` reads a `utf-16` label with no byte order mark as `utf-16be` (RFC 2781 § 4.3), so bodies, encoded words, and RFC 2231 values agree. Only the `MIME_WORD_PARAMETERS` parameters (`name`, `filename`) decode encoded words, which RFC 2047 § 5 forbids in a parameter but mail software writes in a file name. `parseMIMEPart` refuses more than `EML_MAX_BYTES` with `RANGE`, a declared bound in place of catching host errors, which would also hide a stack overflow. The `.msg` reader claims the sectors of every stream the directory tree reaches once at construction, as olefile checks the entries it loads; an entry outside the tree is never read, so it claims nothing.
- **Enclosed messages.** `chain.messages` holds the root message, then each enclosed message depth-first in document order. The enclosing part stays in `attachments` with its bytes: the transfer-decoded part for `.eml`, the burned standalone file for `.msg`.
- **Addresses.** `to` and `cc` stay strings in the `formatEmailAddress` shape; several `From` mailboxes join with `, `.
- **Codepages.** `PT_STRING8` values decode in `options.encoding`, else the label `resolveCodepage` gives for `messageCodepage`, else `windows-1252`. `internetCodepage` decodes the binary PidTagHtml body only.
- **Deferred-items rulings (0.0.24, 2026-12-03).** A `multipart/*` part `parseMIMEPart` leaves childless reads, in `extractMessage`, as text/plain body text when its type names no `boundary` (RFC 2045 § 5.2) or its body holds no delimiter line (the package's recovery), and as nothing when its delimiter lines enclose no content; `parseMIMEPart`'s tree does not change. Each attachment owns its buffer, so an `.eml` chain nested `n` levels holds at most `n + 1` times the input in attachment bytes, and a base64 or quoted-printable enclosure decodes twice; `MIMEPart.bytes`, shared views, lazy bytes, and reading a forbidden encoding as an opaque attachment are excluded. A `.msg` construction refuses with `RANGE`, before any burn, a burn volume past `MSG_MAX_BURN_FACTOR` (64) times the input, counting each stream's length and one directory record per entry, because every embedded message's standalone burn copies the root's named-property storage. A detached input is refused with `RANGE` at construction, `attachment`, and `burn`. `CYCLE` covers a structure that nests past its depth bound, and `RANGE` covers the burn volume and a detached buffer.
- **Names.** `parseMIMEHeaders` becomes `extractMIMEHeaders`, because a `parse*` name promises `T | undefined`. `parseMIMEPart` keeps its name: parser recursion stays in `parsers.ts` under `parse*`. `decodeForgivingBase64` becomes `decodeMIMEBase64`. No added name collides with a fleet guide.

### Contract

- **Removed:** `MSGEncoding`, `decodeForgivingBase64`, `encodeLossyUTF8`, `decodeLossyUTF8`, `decodeLossyWindows1252`, `resolveEncoding`, `parseMIMEHeaders`, `UTF8_SEQUENCE_MINIMUM`, `WINDOWS_1252_HIGH`.
- **Changed:** `MSGOptions.encoding?: string`; `MIMEPart.body` and `MIMEPart.parts` documentation; `EmailChain.messages` documentation; `decodeText(bytes: Uint8Array, label: string): string | undefined`; `decodeMIMEEncoding(body: Uint8Array, encoding: string): Uint8Array`; `decodeMIMEText(body: Uint8Array, encoding: string, charset: string | undefined): string`; `parseMIMEPart(bytes: Uint8Array, depth?: number): MIMEPart`; `FALLBACK_CHARSET` becomes `'windows-1252'`, the label a non-UTF-8 byte run decodes in.
- **Added:** `EmailAttachment.id?: string` (the `Content-ID` without angle brackets, or PidTagAttachContentId); helpers `supportsEncoding`, `inferCharset`, `decodeMIMEBase64`, `decodeQuotedPrintable`, `decodePercentEncoding`, `scanSeparators`, `extractMIMEHeader`, `extractMIMEHeaders`, `extractAddresses`, `resolveCodepage`, `decompressRTF`, `extractRTFHTML`; shaper `collectMessages`; constants `MIME_PARAMETER_HEADERS`, `MIME_ENCLOSED_TYPES`, `MSG_CODEPAGES`, `RTF_DICTIONARY`, `RTF_CRC_TABLE`, `RTF_COMPRESSED_MAGIC`, `RTF_UNCOMPRESSED_MAGIC`.
- **Added in 0.0.24:** type `MIMEDelimiter`; helper `scanDelimiters`; constant `MSG_MAX_BURN_FACTOR`. **Changed in 0.0.24:** the `MSGErrorCode` definitions of `CYCLE` and `RANGE`; the `EmailAttachment`, `EmailChain`, and `MSGInterface` remarks; the `MSG` constructor, `attachment`, and `burn` `@throws`.

### Units

| Unit | Rows | Role | Owns | After | Estimate (lane hours) |
| ---- | ---- | ---- | ---- | ----- | --------------------- |
| U0 | R16 | `builder` | `tests/src/core/*.test.ts` placement and the setup describes; no source | none | 1 |
| U1 | R1, R2, R9 parser, R10 `readUTF16String`, R11, R15 | `opus`, objective lane | `types.ts`; `helpers.ts` codings and `readUTF16String`; `parsers.ts`; `constants.ts` removals; `validators.ts`; the `MSG.ts` `.eml` branch, the `encoding` check, and the `#decodeValue` label; `shapers.ts` `extractMessage` byte adaptation; the tests and setup files these make false | U0 | 8 |
| U6 | R12 | `builder` | the boundary block in `tests/src/core/shapers.test.ts`; `burnCFB` only on a red row | U0 | 2 |
| U2 | R3, R4, R9 headers, R13 | `opus`, objective lane | `helpers.ts` header, parameter, address, and encoded-word region; `constants.ts` `MIME_PARAMETER_HEADERS`; the `from`, `to`, and `cc` lines of `extractMessage` | U1 | 4 |
| U5 | R7 (PidTagHtml and RTF) | `opus`, objective lane | `helpers.ts` RTF and codepage region (`resolveCodepage`, `decompressRTF`, `extractRTFHTML`); `constants.ts` `MSG_CODEPAGES` and `RTF_*`; `tests/fixtures/matrices/rtf.md` and its catalog; the `html` line of `extractMessageFromMSG` | U1 | 8 |
| U4 | R5, R6, R8, R10, R14 (`.msg`) | `opus`, objective lane | `MSG.ts` apart from the `.eml` branch; `shapers.ts` `extractMessageFromMSG` apart from its `html` line | U5 | 6 |
| U3 | R5, R6 (`.eml`) | `opus` | `parsers.ts` enclosed branch; `constants.ts` `MIME_ENCLOSED_TYPES`; `shapers.ts` `extractMessage` part walk and `collectMessages`; the `MSG.ts` `.eml` chain line | U2 | 3 |
| U7 | R9, R10 bar | `verifier` | `tmp/` only | U1 to U6 | 1 |
| U9-0 | H1 | Orchestrator | the `package.json` `dependencies` entry `"@orkestrel/html": "^0.0.21"` and `package-lock.json`, by one install | html 0.0.21 publishes; U3, U4 | 0.25 |
| U9 | H2, H3, H4, H6, H7 | `opus`, objective lane | `types.ts` `EmailSourceHandler`; `parsers.ts` `parseContentId`; the `helpers.ts` projection region (`messageToHTML`, `scanContentIds`, `rewriteImageSources`); `src/core/compilers.ts` (added) and its barrel line; their describes in `parsers.test.ts`, `helpers.test.ts`, and `compilers.test.ts` (added); `tests/src/core/integration.test.ts` and `tests/fixtures/related.eml` (added); the distribution case; the `guides/msg.md` Surface rows; a linear-cost probe under `tmp/probes/` | U9-0 | 6 |
| U8 | R17, R18, the § HTML layer prose | `opus`, subjective lane | `guides/msg.md`, `README.md`, TSDoc on changed declarations, `tests/guides.test.ts`, `package.json` `engines` | U7, U9 | 3 |

U2 and U5 run in parallel in separate worktrees after U1 merges, then U3 and U4 after U2 and U5 merge, because U4 reads `resolveCodepage` from U5 and U3 extends U2's `extractMessage`; each writer owns the declarations its row names in a shared file. Every unit proves each defect red on d4b691f and green on its result, runs format, lint, typecheck, and its project's tests on the touched scope, and probes each load-bearing line with `mutate.ts`.

### HTML layer

The user asked on 2026-12-03 for msg to work with `@orkestrel/html` the way `@orkestrel/markdown` does: html owns the HTML AST, its parser, its sanitize floor, and its renderers, and msg owns the projections that are mail knowledge. That request is the explicit authorization `AGENTS.md` requires for the runtime dependency. The design round ran 2026-12-03 on `tmp/units/html-design-brief.md` (lanes `html-subjective` and `html-objective`); the reconciliation reads `tmp/probes/html-layer.ts` on the html 0.0.20 tarball.

| Row | Capability | Ruling | Unit | Evidence |
| --- | ---------- | ------ | ---- | -------- |
| H1 | `@orkestrel/html` as a runtime dependency, msg staying at layer L2 | implement, pinned `^0.0.21`: the layer relies on html's rulings for `title`, the implied `head` close, and the tree-pass rewrites | U9-0 | catalog; lockfile |
| H2 | A sanitized HTML projection of a message body, composed from html's parser, sanitizer, and serializer, as `renderMarkdownHTML` composes them | implement as `renderMessageHTML` | U9 | `guides/markdown.md` § Sanitization policy |
| H3 | `cid:` references resolved to the attachment whose `id` matches, through a caller's resolver or a defined default, under html's URL floor | implement: the caller's `EmailSourceHandler` is the only source of a URL, written before the floor; the default leaves the image without `src` | U9 | probe: `blob:` kept under widened schemes, refused by default |
| H4 | A text projection of a body when the message carries no `text/plain` part, through html's `renderText` | implement as `renderMessageText`, sanitizing before `renderText` | U9 | probe: `renderText` keeps `\r\n` in a hand-built `pre` |
| H5 | A content projection through `distill`, for a reader, a preview, or a language model | exclude: `new HTML(messageToHTML(message)).distill()` adds no mail knowledge, and a wrapper forwards 1:1 | | `AGENTS.md` wrapper law |
| H6 | The attachments an HTML body references by `cid:`, told apart from the ones it does not | implement as `scanContentIds`, with no `EmailAttachment` member | U9 | deferral "An `inline` member" |
| H7 | A `text/plain`-only message projected to HTML, escaped through html's renderer | implement inside `messageToHTML`: one `pre` holding one text node | U9 | probe: the hand-built `pre` renders verbatim |
| H8 | A markdown projection through `@orkestrel/markdown` `htmlToMarkdown`, in msg or by the consumer's own composition | exclude: the consumer composes `htmlToMarkdown(messageToHTML(message))`; a markdown dependency lifts msg to L3 and the user did not name it | | `AGENTS.md` dependency law |

**Rulings on the lanes' tensions.**

- Names: functions take the `Message` noun of `extractMessage`; types keep the `Email` prefix. `messageToHTML`, `scanContentIds` (`scan*` walks a structure and returns its findings), `parseContentId`, `rewriteImageSources`, `renderMessageHTML`, `renderMessageText`, and the type `EmailSourceHandler = (attachment: EmailAttachment) => string | undefined`.
- Placement: `messageToHTML`, `scanContentIds`, and `rewriteImageSources` in `helpers.ts`, importing html functions and no class; `parseContentId` in `parsers.ts`; the two doors in an added `compilers.ts`, markdown's home for the same door.
- `messageToHTML(message): HTMLDocument` is inert: `parseDocument(message.html)` when `html` is non-empty, else a `pre` over `message.text`, else an empty document. It judges no URL and drops nothing.
- `rewriteImageSources(document, sources: ReadonlyMap<string, string>)` runs on `pruneDocument`, never `rewriteDocument` or `map`, because `pruneDocument` fails closed on a throw. It removes every `src` from every element and gives `src` back only to an `img` whose `cid:` id has a URL in `sources`. html 0.0.21's prune hands no children to an element at level 64 (html plan row Q1.4), so content at that depth leaves the sanitized body; U9 rereads the probe's depth rows (62 to 65) on the 0.0.21 build.
- `renderMessageHTML(message, source?)` takes the handler positionally and no sanitize option, as `renderMarkdownHTML` takes none. Pipeline: `messageToHTML`, `scanContentIds`, one handler call per referenced id over a first-wins `Map` of attachments, `rewriteImageSources`, `sanitize` with `src` added to the attributes and `blob` added to the schemes, `renderHTML`. A handler error propagates unchanged.
- `blob` joins the door's schemes: an object URL is the browser resolver, and an authored `blob:` value names only an object URL the reader's own origin minted.
- `scanContentIds(document): ReadonlySet<string>` reads only `img` `src`, normalizes through `sanitizeURL(value, ['cid'])` (the probe reads entity, space, and case variants normalized to one `cid:` form), and percent-decodes through `decodePercentEncoding`. Ids compare exactly.
- `title` and `head`: msg prunes neither. The probe reads three html defects, which html 0.0.21 rules (html plan rows Q3, Q4, and Q5): `sanitize` removes `title` whole unless the allowlist names it, so the probe's input reads `<p>B</p>`; an open `head` closes before body content; and the parser drops the line feed after `<pre>`. U9 reads each on the 0.0.21 build and adds no `title` drop of its own.
- html 0.0.21 renames `attributeOf` to `findAttribute` and its non-guard `is*` predicates to `matches*` (html plan § Design rulings); U9 composes the renamed exports.

## Performance bar

Ruling 2026-12-03, at the user's direction: comparison runs against d4b691f stop. The readings U1 to U4 recorded in § State stand. U7 reads the latest build against itself: each path the following bar names grows within its spread of linear from N to 4N, and the HTML layer U9 adds reads linear the same way. The following text records the bar U1 to U4 met.

The bar reads the cost probe's 4000000-byte input (5874266 `.eml` bytes) in an interleaved comparison with identical-side calibration (`orkestrel-harden` § Scripts, `interleave.ts`).

- `.eml` parse: at least 10 times faster than d4b691f. Reason: at the measured 4 MB/s, a 25 MB message, the common provider limit, takes about 6 seconds and about 2 GB of heap.
- `.msg` parse and burn: no slower than d4b691f beyond the calibrated identical-side spread. The synthetic `.msg` carries no RTF and no embedded message, so both sides do the same work.
- The four fixtures: the candidate gains HTML recovery from RTF and enclosed-message extraction, which d4b691f skips. The reading reports the cost each added capability adds, timed alone on the candidate; the fixtures time less those costs is no slower than d4b691f beyond the calibrated spread.
- Each probe takes its own identical-side calibration. The `.eml` calibration reads 2.56% (`tmp/units/aa-eml.txt`, 6 rounds, 2026-12-03).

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

| Deferral | Reopen trigger |
| -------- | -------------- |
| A structured `EmailAddress` type with a bare address member | a consumer needs the bare address |
| An `inline` member for `Content-Disposition: inline` and the `.msg` hidden flag | a consumer needs that fact beyond `id` |
| A link from an attachment to the enclosed message it carries | a consumer needs the message tree rather than the chain |
| `bcc` on `EmailMessage`, and RFC 3676 `format=flowed` | a consumer asks for it |
| Converting `\fromtext` RTF to HTML | excluded: it needs an RTF-to-text interpreter msg does not carry; the text body reaches HTML through the `messageToHTML` `pre` projection |
| Remote images through `renderMessageHTML` | a consumer needs them through the door rather than by composing `messageToHTML` with `sanitize` |
| Quoted-reply and signature separation | a consumer needs a reply's own content, with a declared admitted form |
| `a href="cid:"` linked to an attachment download, CSS `url(cid:)`, and `Content-Location` references | a consumer or a real file needs one |
| The mbox `From ` line | an mbox consumer |
| A browser test project for `core` | the package adds one |
| An `attachMethod` member on `MSGFieldData`; the TSDoc states that `PidTagAttachMethod` sets `embedded` and has no member | a consumer needs the method beyond `embedded` |
| An undelimited `multipart/*` body reads whole as text: no boundary is recovered from the body, and a body under `base64` or `quoted-printable` is not split after decoding; a `boundary` that holds a line feed finds no delimiter line and reads the same way; a `boundary` outside the RFC 2046 grammar in any other way still delimits | a real file that carries one, or a parse cost that grows faster than its input |
| `.eml` attachment bytes reach the input size times one more than the enclosure depth (22.93 MB at 16 levels from 1.37 MB), bounded by `MIME_MAX_DEPTH`; a `base64` or `quoted-printable` enclosed body decodes twice (41 percent of construction at depth 4); shared views, lazy bytes, a `MIMEPart.bytes` member, and reading the forbidden encoding as an opaque attachment are excluded | a real file that carries an encoded `message/rfc822` or `message/global` part and whose construction time a consumer reads, or a consumer that cannot hold the chain of a real file |
| `.msg` construction burns each embedded message's standalone file, each with a copy of the root's named-property storage; `MSG_MAX_BURN_FACTOR` refuses a burn volume past that multiple of the input; the burn volume counts stream lengths and directory records, not each burned file's header, tables, and padding; a lazy `bytes`, a conditional storage copy, and an exact burned-size measure are excluded | a consumer reads the burn cost of a real file, the bound refuses a real file, or a consumer sizes memory from the factor |
| `attachment` and `burn` read the caller's input, so an overwrite after construction, or a shrink followed by a growth of a resizable buffer, changes their bytes with no error (the growth reads zeros: `tmp/units/review24-readings.md` reading 5); an owned copy is excluded | a consumer that reuses the input's buffer while it holds an instance |
| A stream size reads at its low 32 bits, so a version 4 stream of 4 GiB or more is misread; a storage's size and an unreached entry's size are never judged | a real file that carries one |
| An `.eml` `MSG` instance keeps a view over the caller's input that it never reads again | a consumer that holds `.eml` instances and reads the retained input |
| A part with no header fields inside `multipart/digest` reads as text/plain, where RFC 2046 § 5.1.5 gives `message/rfc822` | a real digest file |

## Open decisions

None recorded.

## State

- d4b691f adopts scaffold 0.0.154 and test 0.0.54; the release chain passes in a fresh clone of d4b691f.
- 57ae8b1 opens the campaign. The design round ran 2026-12-03 and is reconciled in § Claims.
- Census baseline on d4b691f: `discovery.js --cases` reads 18 duplicate and 25 orphan rows over `tests/`.
- Accepted: U0 (50c4d5c), U6 (faf70ef), U1 (0774a6f). U1 reads the synthetic `.eml` parse 1470.66 ms against 71.44 ms, the synthetic `.msg` 43.28 ms against 17.36 ms, and the four fixtures 2.913 ms against 2.444 ms, interleaved against d4b691f (fixtures identical-side spread 5.11%).
- Accepted: U2 (263fbe7). Header parsing grows 3.73 times at four times the fields (1000 against 4000, identical-side spread 4.2%) against 9.63 times at d4b691f; at 8000 against 32000 it grows 6.19 times where a bare `Map` build over the same fields grows 5.20 times, so the residue is the host's allocation, and the ruling closes the linear-cost item on the 1000 reading. Gates on 263fbe7: format and lint over tracked files, typecheck, `test:src`, `test:setup`, and `test:guides` exit 0; `test:policy` exit 0 in a clean clone (the live worktrees under `.claude/worktrees/` fail it in place).
- Accepted: U3 (89eee88). Red at d4b691f and green on 89eee88: a forwarded message read one subject, and an unnamed inline image with a `Content-ID` read no attachment; 25 `mutate.js` probes each fail a test. Extraction grows 3.79 times at four times the leaf parts (2000 against 8000, calibrated bar 4.16) and 3.97 times at four times the sibling enclosed messages (1000 against 4000, bar 4.02), where d4b691f reads 5.32 against a bar of 4.38. Gates on 89eee88: format and lint over tracked files, typecheck, `test:src` (449), `test:setup` (31), and `test:guides` (31) exit 0; `test:policy` exit 0 in a clean clone. U8 carries the `MIME_MAX_DEPTH` summary, which names multipart nesting alone where enclosed levels also count; U4 extends the `EmailChain.messages` remark to `.msg`.
- Accepted: U5 (df712be, from worktree commit 339d2b5 on 0774a6f). Red at d4b691f and green on df712be: `html` read `''` for all four fixtures and for a burned `.msg` carrying only binary PidTagHtml in codepage 1251 or only RTF; each reads its HTML. `decompressRTF` returns the MS-OXRTFCP worked example byte for byte and `undefined` for each corrupt frame, and a `RAWSIZE` of `0xFFFFFFFF` adds under 1 MiB to `arrayBuffers`. `tests/fixtures/matrices/rtf.md` covers 384 cells with every `scanMatrix*` check clean. 71 `mutate.js` probes each fail a test. Decompress and extract read about 39 ns per RTF byte on a 4 MiB body (164.216 ms, median of 21, `tmp/lane/u5-wt/`).
  - The 50225 → `iso-2022-kr` entry in `MSG_CODEPAGES` stays: Windows code page 50225 is ISO 2022 Korean, the Encoding Standard maps `iso-2022-kr` to the replacement encoding, which `TextDecoder` refuses, so the entry reaches the `FALLBACK_CHARSET` branch of `resolveCodepage` without a stub.
  - Merge: the conflicts in five files resolved by hand, the guide's constants table by `tmp/probes/resolve-guide.ts`, and the `FALLBACK_ATTACHMENT_NAME` guide row set to U3's summary. Gates on df712be: `format:check`, `lint:check`, `check`, `test:src`, `test:setup`, `test:guides`, `test:tree`, `test:policy`, and `test:config` exit 0 (`tmp/lane/orch-*.log`).
  - U8 carries a Shapers sentence on the `html` source order (`bodyHTML`, binary PidTagHtml, RTF) and Tests-list entries for the RTF and codepage tests and `rtf.md`.
- Accepted: U4 (4a768a2, from worktree commit d1e3e2a on b21b6de). Red at d4b691f and green on 4a768a2: `msgInMsg.msg` read one message, a hidden attachment read no attachment, `PidTagAttachContentId` set no `id`, a `PT_STRING8` value in codepage 1251 read `'Ïðèâåò'`, and `appointmentStart` (0x820D) read `undefined`; each reads its value. 10 `mutate.js` probes each fail a test.
  - Growth from N to 4N at N=4000: d4b691f reads attachments +82.2% and recipients +76.4% over 4 times N; 4a768a2 reads −26.7% and −19.3%. The `.msg` parse reads 9.04 ms against 17.37 ms and the burn 7.40 ms against 8.92 ms (20 rounds, `tmp/lane/u4-wt/`).
  - The R10 named-property row passes. At N=2000 the 4N reading sits 12.5% above 4 times N, inside its spread of 18.6% (2 × 1.17 ms over the 12.61 ms median); at N=8000 it sits 6.9% below.
  - Rulings: an embedding attachment takes the first non-empty name of `fileName`, `fileNameShort`, `${subject}.msg`, `${display name}.msg`, and `FALLBACK_ATTACHMENT_NAME`, matching U3's `${subject}.eml`. An attachment embeds a message only when it holds the `3701000D` storage and `PidTagAttachMethod` is 5, so an afStorage (6) attachment reaches `attachments` as its burned storage. An attachment with no data stream reaches `attachments` with zero bytes. A `PT_STRING8` value decodes in `options.encoding`, then the storage's `messageCodepage`, then its embedder's label. A string-named entry the file supplies is not recorded. An embedded message's property stream header reads 24 bytes, which keeps its properties when `nextRecipientId` is 0.
  - Gates on 4a768a2: `format:check`, `lint:check`, `check`, `test:src` (561), `test:setup` (64), `test:guides` (31), `test:tree` (5), `test:policy` (188, 1 skipped), and `test:config` (667, 16 skipped) exit 0 (`tmp/lane/u4-gates-*.journal`).
  - U8 carries the sentences U4 makes false: `types.ts` lines 77–78 (`MSGNameIdEntry` `named` and `name`), 144 (`embedded`), 148 (`folder`), 423 (the `MSGOptions.encoding` default), and 452–453 (`MSGInterface.attachment`); `MSGFieldData` and its `guides/msg.md` row, which lack `attachMethod`; `constants.ts` lines 546–547 (`FALLBACK_CHARSET`) and 552–555 (`FALLBACK_ATTACHMENT_NAME`) with `guides/msg.md:138`; and `guides/msg.md` lines 53 (`Object.assign`) and 381 (`attachment(index)`).
  - The falsify round examines the `html` of the message `msgInMsg.msg` embeds, which reads as text rather than markup.
- The § HTML layer design round ran 2026-12-03 and is reconciled there; U9 waits on U4 and the html 0.0.21 release, and U7 reads the build after U9.
- Ruling on order, 2026-12-03, at the user's direction to remove idle time: U9 starts before html publishes, on the html 0.0.21 candidate packed from html 97d391a (`/home/user/html/tmp/packs/orkestrel-html-0.0.21.tgz`) and installed with `npm install --no-save`, which nests html 0.0.20 under `@orkestrel/markdown` and `@orkestrel/template` and leaves `package.json` and the lockfile unchanged. U9 writes the `dependencies` entry; U9-0 shrinks to the publish install that writes the lockfile, followed by the gates. U8 follows U9 without waiting on the publish, and the candidate is repacked and reinstalled when html U8 merges. U9 dispatched from `tmp/units/u9-html-brief.md` in a worktree on fbd192a.
- Accepted: U9 (bf0e8e7, from worktree commit f8a85f5 on 3ac5d78; journals `tmp/lane/mu9-wt/`). `renderMessageHTML` rewrites each `cid:` image source to the URL the caller's `EmailSourceHandler` answers for its attachment, then sanitizes under `SAFE_ATTRIBUTES` plus `src` and `SAFE_URL_SCHEMES` plus `blob`; `renderMessageText` renders the sanitized document's text; `tests/fixtures/related.eml` drives a `multipart/related` message end to end. 24 `mutate.js` probes each fail a test.
  - Ruling on the import cycle U9 adds, `helpers.ts` importing `parseContentId` from `parsers.ts`, which imports `helpers.ts`: it stands. `.claude/rules/architecture.md` § Kind purity keeps the leaf pair class-free, and `parsers.ts` imports no implementation class; veneer's `src/browser/helpers.ts` and `src/browser/parsers.ts` ship the same cycle. `parseContentId` is a `parse*` coercion returning `string | undefined`, so it stays in `parsers.ts`.
  - Gates on bf0e8e7 in the clean clone `tmp/mg`, on the html candidate: `format:check`, `lint:check`, `check`, `build`, `test:src` (615), `test:setup` (64), `test:tree` (5), `test:guides`, `test:policy` (188, 1 skipped), and `test:config` (667, 16 skipped) exit 0 (`tmp/lane/mg9.journal`). `test:distribution` waits for the html 0.0.21 publish.
- Accepted: U7, read by the Orchestrator on bf0e8e7 in `tmp/mg` (`tmp/probes/u7.ts`, `tmp/lane/mu7.journal`). Each path grows within its bar of linear from N to 4N, the bar 4 × (1 + the identical-side spread): `.eml` parse 3.360 (bar 4.154), `.msg` parse 2.204 (bar 4.107), and `.msg` burn 3.905 (bar 4.346) at N = 1000000 over 9 interleaved fresh processes; `renderMessageHTML` 4.289 (bar 5.458) at 200 rows over 15 rounds, where the quadratic control reads 24.107.
- Accepted: U8 (2bed441, from worktree commit 9baf3c6 on e1d2c8f; report in the session, journals `tmp/lane/mu8-wt/`). The guide, the README, and the TSDoc of `constants.ts`, `shapers.ts`, and `types.ts` state what e1d2c8f does: the 13 carried sentences and 11 more the sweep found; the guide adds § Sanitization policy with the H5 and H8 compositions, and `tests/guides.test.ts` runs its four fences; `engines.node` reads `>=22.18.0`. The `src/` diff holds comment lines alone. Gates in the worktree: `format:check`, `lint:check`, `check`, `test:guides` (34), `test:src` (615), `test:tree` (5), and `test:policy` (188, 1 skipped) exit 0.
  - Rulings on its unknowns, applied in U9-0: `attachMethod` stays prose and enters § Deferrals; `tests/guides.test.ts` imports `@orkestrel/markdown` for the H8 fence, so U9-0 declares it in `devDependencies`; the fence values were read on the html candidate, so `test:guides` reruns after U9-0.
- Accepted: U9-0 (73c708d), after html 0.0.21 published (shasum `e0ea5f4a…`, equal to its release pack). `package.json` pins `@orkestrel/codec` `^0.0.15` and `@orkestrel/html` `^0.0.21` and declares `@orkestrel/markdown` `^0.0.26` in `devDependencies`; the lockfile records each. On a045637 with the html release pack, `format:check`, `lint:check`, `check`, `build`, and `npm test` exit 0, `test:guides` included (`tmp/lane/mg10.journal`). The release chain passes in a fresh clone of 73c708d, 8 of 8 steps, `test:distribution` (13) included (`tmp/units/steps-u90/`).
- The falsify round dispatched on a045637 in `tmp/mg`, two `reviewer` lanes on Claude Opus 5.5: lane A over `.eml` and the HTML layer (`tmp/units/falsify-eml-brief.md`), lane B over `.msg`, test placement, and the documentation (`tmp/units/falsify-msg-brief.md`).
  - Lane A failed claims 2 (utf-16 byte order), 3 (encoded words in every parameter), and 7 (a quadratic word grouping and no input bound), with O1 to O3 and the nesting-memory advisory outside the claims. O1 is an html need: a carriage return parsed from `&#13;` rendered raw and reparsed as a line feed; html 0.0.22 repairs it (html plan § State). O2, the `Content-ID` comment, is repaired; O3 and the advisory enter § Deferrals.
  - Lane B: claim 2 holds with its wording corrected. Findings 1 (the inherited codepage a standalone burn dropped), 6a to 6c (sizes and shared or unbounded chains), 7 and 10 (test placement and an unkilled guard), 8i (a `.msg` `Content-ID`'s whitespace), 8ii (sibling order), and O1 (a mini-FAT start at sector 0) are repaired; 8iii closes with the ownership pass, and the eager-burn advisory enters § Deferrals.
- Accepted: the fix round (5d3bdbc, with the `.msg` repairs from worktree diff `tmp/units/fix-msg.diff` on 15d04b3, unit `tmp/units/fix-msg-brief.md`). Each defect fails a test before its repair; 39 `mutate.js` probes each fail a test and their restored runs pass (`tmp/probes/fix/`, `tmp/lane/fixmsg.journal`, `tmp/lane/msgfix-reach.journal`). A crafted 3072-byte `.msg` that held 278 MB at construction is refused in 0 ms, and the 4 MB synthetic `.msg` parse reads 8.84 ms against 19.81 ms on 15d04b3 (10 interleaved rounds); the fixtures read no slower. Gates on 5d3bdbc: `format:check`, `lint:check`, `check`, and `npm test` exit 0, `test:src` 653 (`tmp/lane/msgfix-*.journal`).
  - Ruling on the unit's choice to claim every stream entry: the pass claims only entries the tree reaches, and a test pins an unreached entry whose size passes the file's.
  - The closure check (`tmp/units/closure-fix-brief.md`, one `checker` lane on Claude Haiku 5.5) read `VERDICT: FAIL A5`: the `EmailAttachment` `id` TSDoc left out the whitespace a `.msg` `Content-ID` loses. The record commit repairs it and a 107-character comment line in `shapers.ts`; `test:src` 653 and `test:guides` 34 pass on it (`tmp/lane/msgclose-*.journal`).
  - The `parseMIMEPart` test at `EML_MAX_BYTES` allocates 536,870,888 bytes; it stays, because it is the only check on the bound's edge, and `test:src` passes in 3 s on this host.
  - Process: the `.msg` unit sent mutant output to `/dev/null`; the Orchestrator sent one `oxfmt` run and one gate run to `/dev/null`.
- codec 0.0.16 reads its Base64 walks through value tables (codec plan § State), and html 0.0.22 writes a carriage return as `&#13;` (html plan § State); both published on 2026-12-03, each registry `dist.shasum` equal to its release pack. On the two release packs, msg's `check`, `build`, and `test:guides` pass, and `test:src` fails only the CRLF render expectation (`tmp/lane/mc16-final.journal`).
- The pin commit sets `@orkestrel/codec` `^0.0.16` and `@orkestrel/html` `^0.0.22` by one install from the registry. The CRLF render test expects `&#13;` before the line feed and reads the text back through `parseDocument`, and the § Sanitization policy step 1 sentence names the encoding. `format:check`, `lint:check`, `check`, `build`, `npm test`, and `test:distribution` exit 0, `test:src` 653 (`tmp/lane/msg-pin16-gates.journal`).
- Process: the Orchestrator wrote two export lists to the scratchpad through a shell redirect.
- The release commit f393e4a bumps 0.0.22 to 0.0.23: `compare.js` reads 4 files changed against the published 0.0.22, and `pins.js` reads 0 hits (`tmp/lane/msg-compare.journal`). The release chain passes in a fresh clone of f393e4a, 8 of 8 steps (`tmp/units/steps-0023/`), and the pack from that clone reads shasum `7b801cad1d7ed1050be01c14ff9500f04c10a765` (`tmp/packs/rel23/`). A consumer that installs only the pack loads it through ESM and CommonJS, parses a two-part `.eml`, gives the `cid:` image the handler's URL, drops the remote image's `src`, and renders a CRLF text body as `&#13;` and a line feed (`tmp/consumer23/probe.ts`).
- Released: `@orkestrel/msg@0.0.23` on 2026-12-03 from `tmp/rel23` (f393e4a), on the user's one-time code. `window.js` reads the upload accepted and the registry tarball served; the registry's `dist.shasum` reads `7b801cad1d7ed1050be01c14ff9500f04c10a765`, the shasum of `tmp/packs/rel23/orkestrel-msg-0.0.23.tgz`, and its dependencies read `@orkestrel/codec` `^0.0.16` and `@orkestrel/html` `^0.0.22` (`tmp/units/publish--orkestrel-msg.log`).
- Round 0.0.24, opened 2026-12-03 at the user's direction to work the three falsify deferrals (O3, `.eml` nesting memory, `.msg` eager burn), with Claude Fable 5.2 to plan, design, and decide.
  - Evidence on 11bb57d (`tmp/units/deferred-evidence.md`): every malformed multipart shape (no delimiter line, delimiters with no content, no `boundary`) yields no text and one attachment named `attachment` (`tmp/probes/deferred/o3.ts`); at a 1,000,000-byte innermost attachment, retained memory reads 2.4 to 23 MB for a 1.37 MB `.eml` at depth 1 to 16 and 2.0 to 17 MB for a 1.0 MB `.msg`, whose construction reads 4 to 34 ms (`tmp/lane/def-depth.journal`).
  - Design: a deep round the user named, on one brief. The subjective lane and the design run on Claude Fable 5.2 (`tmp/units/deferred-design-fable-brief.md`); the objective lane runs blind on Claude Opus 5.5 (`tmp/units/deferred-design-brief.md`), because Gemini 4 Carbon and its fallbacks Gemini 4 Neon and GPT-6 Astra are dark (no `agy` and no `codex` binary). An Opus subjective lane started before the user's direction was stopped unread.
  - Readings (`tmp/units/deferred-readings.md`): the `.msg` construction copies the root's named-property storage into every embedded message's standalone burn, so a crafted file reads 45.8 to 181.6 times its size in attachment bytes from its stream bytes, and 36 to 141.1 times from zero-length streams alone, in 152.6 to 960.5 ms (`tmp/lane/def-burn.journal`, `tmp/lane/def-r1.journal`); 0.0.23 carries this defect over § Release bar. Nesting alone peaks at 16.61 times the input at depth 31, and the fixtures at 0.86. A transferred input makes `new MSG`, `attachment`, and `burn` throw a raw `TypeError` (`tmp/lane/def-fable.journal`, `tmp/lane/def-r1.journal`). A base64 enclosure decodes twice: 41 percent of construction at depth 4. The RFC passages read as both lanes recalled; RFC 2045 § 6.4 forbids base64 and quoted-printable on composite types.
  - Rulings (`tmp/units/deferred-fable-rulings.md`), by the Fable lane after reconciliation: D1 implements the objective lane's form, `scanDelimiters` and `MIMEDelimiter` in `helpers.ts` and `types.ts`, `parseMIMEPart` unchanged, an undelimited or boundary-less childless `multipart/*` read as `text/plain` and an empty container read as nothing; the boundary-less row of § Deferrals shares that mechanism and closes with it. D2 retains the per-level copy and the second decode; `MIMEPart.bytes` and reading a forbidden encoding as an opaque attachment are excluded. D3 repairs with `MSG_MAX_BURN_FACTOR`, defined as `MSG_MAX_HIERARCHY_DEPTH`, over a burn volume that counts stream bytes and one directory record per entry, refusing the whole file with `RANGE` before any burn. A detached input is refused with `RANGE` at construction, `attachment`, and `burn`. `CYCLE` widens to cover a structure that nests past its depth bound.
  - Units: U1 (D1, `builder`) and U2 (D3 bound, `opus` in the objective lane) in parallel worktrees, then U3 (input refusal and the contract sentences, `builder`), one review pass, and the gates.
  - U1 accepted as 748d8b9 (`tmp/units/u1-24-report.md`): `scanDelimiters` and `MIMEDelimiter`, the childless-container reading; 12 cases red on 11bb57d's source and green after, 6 of 6 mutations killed, and a seeded differential over 6000 bodies reads identical `parseMIMEPart` trees, with chains differing only where a childless `multipart/*` part sits. The Orchestrator rewrapped one remark line.
  - U2 accepted as e706998 (`tmp/units/u2-24-report.md`): `MSG_MAX_BURN_FACTOR` and `#measureBurns`, matrix row `msg-33`; red on the base source, 10 of 11 mutations killed by the targeted suite, the 11th by `test:setup`; sibling embeddings under the factor read 3.17 times the time from N to 4N against a bar of 4.95, where the 11bb57d build reads 8.2 times for 3.95 times the input on the crossing shape. The Orchestrator's first U2 brief told the unit to stop if a 64-embedding shape passed the factor, which the factor admits by design; the unit stopped, and the brief was corrected.
  - U3 accepted as 6af920c (`tmp/units/u3-24-report.md`): a detached input refused with `RANGE` at construction, `attachment`, and `burn`, probed by a zero-length `DataView` inside `attempt`; the `CYCLE`, `RANGE`, `EmailAttachment`, `EmailChain`, and `MSGInterface` remarks; 4 of 4 mutations killed. The Orchestrator tightened one `EmailChain` sentence.
  - Gates on 6af920c: `format:check`, `lint:check`, `check`, `build`, `npm test` (`test:src` 696), and `test:distribution` 13 exit 0 (`tmp/lane/gates24.journal`).
  - Process: units wrote files through a heredoc (U3), a `cp` and a shell redirect (U2), and ran a stray `python3 --version` (U1); each file was rewritten through Edit or Write or deleted. The Orchestrator chained one commit onto a format check; the guard refused it, and the commit ran alone after the check exited 0.
  - Review on 11bb57d to 6af920c (`tmp/units/review24-report.md`, Claude Opus 5.5, objective lane): FAIL on claims 3, 4, 6, 7, and 8, with findings F1 and F2 outside the claims. The Orchestrator reproduced each by run (`tmp/units/review24-readings.md`): a reached stream whose size field holds 0x80000000 reads negative and passes the burn bound at 181.6 times the input; a `boundary` holding line feeds parses in quadratic time (16.4 times for 4 times the input), and 6af920c scans it twice; one document tree shared by many storages costs quadratic time (4.0 to 4.5 times for 2 times the input, 4.2 s at 1 MB); an input view out of bounds of a resized buffer throws a raw `RangeError` or parses as an empty message; a storage whose child pointer names the root overflows the call stack. Every finding but the negative size and the doubled scan shipped in 0.0.23. Claims 7 and 8: added sentences that misstate the empty-container reading and omit the burn measure, and two surviving mutations.
  - Fix rulings (`tmp/units/fix24-fable-report.md`, Claude Fable 5.2): read the stream size unsigned, so the existing bound refuses it `MALFORMED`; `scanDelimiters` finds no delimiter for a `boundary` holding a line feed; `#buildHierarchy` refuses an entry reached twice with `CYCLE`, one membership set replacing three guards; the constructor refuses with `RANGE` an input view whose `at(0)` throws (reading 2: it throws for every out-of-bounds view, `Buffer` included, where `subarray(0, 0)` passes two); `#assertIntact` drops a disjunct no input makes true. Rejected: clamping the measure, refusing a negative size at read, the CR and RFC 2046 grammar arms, keeping the first parent, and a child-count bound.
  - Fix units: `ua-24` (`opus`, objective lane: `.msg` size, reached-entry guard, view probe, types, and guide; `tmp/units/ua-24-msg-brief.md`) and `ub-24` (`builder`: the line-feed boundary and the shaper rows; `tmp/units/ub-24-mime-brief.md`) in parallel worktrees on 72b659c.
- Next action: accept `ua-24` and `ub-24`, then a re-review of the fix claims, the gates, and the release chain for 0.0.24.

## Sequence

1. Design round: one subjective and one objective lane on one brief, blind to each other; reconcile into units, owned files, order, and the fixed row set.
2. Implement the units, each defect red then green, then consolidate.
3. Run a real consumer on a packed build.
4. One falsify round on the integrated result, then its fix round.
5. Final document pass, the tree-wide gates once, and the release chain in a fresh clone.
6. Release on the user's one-time code.

Step 1 is done. U0, U6, U1, U2, U3, U4, U5, U9, U7, and U8 are accepted (§ State). Steps 1 to 6 are done (§ State); 0.0.23 is released.
