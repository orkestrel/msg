# MSG

What CFB/OLE2 header validation, FAT/SBAT/XBAT sector chains, directory trees, mini-FAT streams, MAPI properties, CFB burning, and refusal precedence do across every input and corruption mode.

## Reading

- A row is one rule. Its condition columns are checks on a subject, a blank cell is no check, and the row matches when every check is met.
- A check is `x`, `not x`, `a | b`, `none a | b`, `> 5`, `< 5`, `>= 5`, `<= 5`, `5..10`, or `outside 5..10`. Inside a table, write the bar as `\|`.
- Its outcome columns are what it concludes, one value a cell. Every row that matches speaks, and no two say different things of one subject.
- A state of `holds` is true of the library today and is verified against real `MSG`, `createMSG`, `burnCFB`, `parseMIMEPart`, and `detectFormat` calls over the binary `.msg` and `.eml` fixtures.

## Axes

| column    | part      | from                                                                              |
| --------- | --------- | --------------------------------------------------------------------------------- |
| area      | condition | `MSG_AREAS`: `format`, `header`, `fat`, `directory`, `stream`, `property`, `burn` |
| inputForm | condition | `MSG_INPUT_FORMS`: `raw`, `descriptor`, or `na` when inapplicable                 |
| boundary  | condition | `MSG_BOUNDARIES`: `constructor`, `result`, `helper`, or `na` when inapplicable    |
| condition | condition | `MSG_CONDITIONS`: fixture, corruption, or option shape under test                 |
| behavior  | outcome   | observed parser, burner, or boundary behavior                                     |
| format    | outcome   | resolved email format (`msg`, `eml`, or `na` when refused before dispatch)        |
| errorCode | outcome   | `MSGErrorCode` emitted (`clear` when no error occurs)                             |

## Format detection and entry boundaries

How `MSG` and `createMSG` resolve raw buffers vs descriptors and enforce CFB magic precedence.

| id    | area   | inputForm  | boundary    | condition          | behavior      | format | errorCode   | why                                                                                     | state | today |
| ----- | ------ | ---------- | ----------- | ------------------ | ------------- | ------ | ----------- | --------------------------------------------------------------------------------------- | ----- | ----- |
| msg-1 | format | raw        |             | rawBytesNonCfb     | refused       | na     | UNSUPPORTED | With raw input, bytes lacking CFB magic refuse as UNSUPPORTED.                          | holds |       |
| msg-2 | format | raw        |             | rawBytesEmpty      | refused       | na     | UNSUPPORTED | With raw input, an empty buffer refuses as UNSUPPORTED before reading headers.          | holds |       |
| msg-3 | format | descriptor | constructor | namedNonEmail      | refused       | na     | UNSUPPORTED | With descriptor input, an unsupported name and non-magic bytes refuse with UNSUPPORTED. | holds |       |
| msg-4 | format | descriptor |             | descriptorEml      | parsed        | eml    | clear       | With descriptor input, `.eml` metadata routes bytes through RFC 2822 MIME parsing.      | holds |       |
| msg-5 | format | descriptor |             | descriptorCfbMagic | parsed        | msg    | clear       | With descriptor input, an unknown extension still sniffs CFB magic as msg.              | holds |       |
| msg-6 | format | raw        |             | rawCfbFixture      | parsed        | msg    | clear       | With raw input, valid CFB magic parses through header and MAPI extraction.              | holds |       |
| msg-7 | format |            | result      | createMsgTotalFail | failureResult | na     | UNSUPPORTED | Through createMSG, unsupported input returns a typed Failure rather than throwing.      | holds |       |

## CFB header bounds and sector marks

How `#parseHeader` verifies minimum size, sector-mark sizing, and FAT/property header offsets.

| id     | area   | inputForm | boundary | condition             | behavior  | format | errorCode | why                                                                              | state | today |
| ------ | ------ | --------- | -------- | --------------------- | --------- | ------ | --------- | -------------------------------------------------------------------------------- | ----- | ----- |
| msg-8  | header |           |          | truncatedUnder512     | refused   | na     | MALFORMED | Valid CFB magic smaller than one 512-byte header refuses as MALFORMED.           | holds |       |
| msg-9  | header |           |          | truncatedAfterHeader  | refused   | na     | MALFORMED | Truncated CFB files past the header refuse with MALFORMED instead of RangeError. | holds |       |
| msg-10 | header |           |          | hugeBatCount          | refused   | na     | MALFORMED | An out-of-range BAT sector count refuses at header validation as MALFORMED.      | holds |       |
| msg-11 | header |           |          | negativePropertyStart | refused   | na     | MALFORMED | A negative directory start sector fails header validation as MALFORMED.          | holds |       |
| msg-12 | header |           |          | sector512Mark9        | parsed512 | msg    | clear     | Header sector mark 9 selects 512-byte sectors for CFB parsing.                   | holds |       |

## FAT, SBAT, and DIFAT/XBAT chains

How sector tables guard against cycles, bad header starts, and large DIFAT allocations.

| id     | area | inputForm | boundary | condition        | behavior     | format | errorCode | why                                                                      | state | today |
| ------ | ---- | --------- | -------- | ---------------- | ------------ | ------ | --------- | ------------------------------------------------------------------------ | ----- | ----- |
| msg-13 | fat  |           |          | fatSelfCycle     | cycleRefused | msg    | CYCLE     | A FAT sector pointing back to itself refuses promptly with CYCLE.        | holds |       |
| msg-14 | fat  |           |          | sbatBadStart     | refused      | msg    | MALFORMED | An out-of-range SBAT start sector refuses with MALFORMED.                | holds |       |
| msg-15 | fat  |           |          | xbatBadStart     | refused      | msg    | MALFORMED | An out-of-range XBAT start sector refuses with MALFORMED.                | holds |       |
| msg-16 | fat  |           |          | difatLargeStream | difatParsed  | msg    | clear     | Large streams allocate DIFAT sectors cleanly and re-parse without error. | holds |       |

## Directory entries and hierarchy cycles

How directory name bounds, self-referential sibling/child chains, directory entries reached twice, and MIME depth caps behave.

| id     | area      | inputForm | boundary | condition               | behavior        | format | errorCode | why                                                                            | state | today |
| ------ | --------- | --------- | -------- | ----------------------- | --------------- | ------ | --------- | ------------------------------------------------------------------------------ | ----- | ----- |
| msg-17 | directory |           |          | clampedEntryName        | clampedInBounds | msg    | clear     | Oversized directory name lengths clamp to the 64-byte slot without RangeError. | holds |       |
| msg-18 | directory |           |          | directoryChildSelfCycle | cycleRefused    | msg    | CYCLE     | A cyclic directory child or sibling chain terminates with CYCLE.               | holds |       |
| msg-34 | directory |           |          | directoryEntryShared    | cycleRefused    | msg    | CYCLE     | Two storages whose child pointers name one entry refuse with CYCLE.            | holds |       |
| msg-19 | directory |           | helper   | mimeNestingOverCap      | cycleRefused    | eml    | CYCLE     | Through parseMIMEPart, multipart nesting past MIME_MAX_DEPTH throws CYCLE.     | holds |       |

## Stream storage and entry bounds

How mini-FAT cutoff routing and oversized stream declarations behave.

| id     | area   | inputForm | boundary | condition             | behavior         | format | errorCode | why                                                                            | state | today |
| ------ | ------ | --------- | -------- | --------------------- | ---------------- | ------ | --------- | ------------------------------------------------------------------------------ | ----- | ----- |
| msg-20 | stream |           |          | miniStreamUnderCutoff | miniFatStream    | msg    | clear     | Payloads under 4096 bytes store in the mini-stream and round-trip intact.      | holds |       |
| msg-21 | stream |           |          | regularFatAtCutoff    | regularFatStream | msg    | clear     | Payloads at or above 4096 bytes store in regular FAT sectors cleanly.          | holds |       |
| msg-22 | stream |           |          | oversizedEntrySize    | refused          | msg    | MALFORMED | A directory entry claiming more bytes than file length refuses with MALFORMED. | holds |       |

## Property extraction, attachments, and range checks

How Unicode properties, encodings, embedded messages, and attachment bounds behave.

| id     | area     | inputForm | boundary | condition               | behavior       | format | errorCode | why                                                                      | state | today |
| ------ | -------- | --------- | -------- | ----------------------- | -------------- | ------ | --------- | ------------------------------------------------------------------------ | ----- | ----- |
| msg-23 | property |           |          | unicodeNamedAndPid      | decodedUnicode | msg    | clear     | Unicode fixtures decode subject, recipients, and named MAPI properties.  | holds |       |
| msg-24 | property |           |          | latin1Option            | parsedLatin1   | msg    | clear     | Supplying the latin1 encoding option parses single-byte strings cleanly. | holds |       |
| msg-25 | property |           |          | attachmentInRange       | readAttachment | msg    | clear     | Reading a valid attachment index returns its name and binary bytes.      | holds |       |
| msg-26 | property |           |          | attachmentNegativeIndex | refused        | msg    | RANGE     | Passing a negative index to attachment refuses with RANGE.               | holds |       |
| msg-27 | property |           |          | attachmentPastEnd       | refused        | msg    | RANGE     | Passing an out-of-bounds index to attachment refuses with RANGE.         | holds |       |
| msg-28 | property |           |          | embeddedInnerMsg        | nestedMsg      | msg    | clear     | Embedded `.msg` attachments preserve inner fields and valid CFB bytes.   | holds |       |

## CFB burning and reconstitution

How `burn()` and `burnCFB()` round-trip valid structures and refuse unburnable trees, and how the constructor bounds the burns its embedded messages need.

| id     | area | inputForm | boundary    | condition           | behavior   | format | errorCode | why                                                                                                           | state | today |
| ------ | ---- | --------- | ----------- | ------------------- | ---------- | ------ | --------- | ------------------------------------------------------------------------------------------------------------- | ----- | ----- |
| msg-29 | burn |           |             | roundTripBurn       | rebuiltCfb | msg    | clear     | Calling burn reconstitutes a valid CFB stream that reparses identically.                                      | holds |       |
| msg-30 | burn |           |             | burnEmlRefused      | refused    | eml    | BURN      | Calling burn on an EML message refuses with BURN.                                                             | holds |       |
| msg-31 | burn |           | helper      | burnOversizedName   | refused    | msg    | BURN      | Through burnCFB, directory names past the CFB character limit refuse with BURN.                               | holds |       |
| msg-32 | burn |           | helper      | burnCyclicGraph     | refused    | msg    | BURN      | Through burnCFB, cyclic directory graphs refuse with BURN.                                                    | holds |       |
| msg-33 | burn |           | constructor | burnVolumeOverBound | refused    | msg    | RANGE     | Standalone burns that would write past MSG_MAX_BURN_FACTOR times the input refuse with RANGE before any burn. | holds |       |
