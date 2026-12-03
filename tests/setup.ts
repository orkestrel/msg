import { MSG_L_BIG_BLOCK_SIZE, MSG_L_BIG_BLOCK_MARK, MSG_SECTOR_SIZE } from '@src/core'

// Base test setup — environment-agnostic helpers loaded first by every
// Vitest project (`setupFiles[0]`). Keep this file free of `node:*` and of
// `document` / `window`: this package is core-only.
//
// The fleet-wide helpers live in `@orkestrel/test`. What remains here is what
// is specific to this package: the byte and eml fixture builders, extracted the
// moment they could serve another test, per `.claude/rules/tests.md`
// § Shared test infrastructure.

// ── Byte fixture builders (generic, environment-agnostic) ──────────────────

/**
 * Encodes each character of a string to one byte (`charCodeAt`), for
 * building ASCII/latin1 wire-format fixtures without `node:buffer`.
 */
export function asciiBytes(text: string): Uint8Array {
	return Uint8Array.from({ length: text.length }, (_, index) => text.charCodeAt(index))
}

/**
 * Returns a copy of `source` with each `[offset, value]` edit applied —
 * `source` itself is never mutated.
 */
export function patchBytes(
	source: Uint8Array,
	edits: ReadonlyArray<readonly [number, number]>,
): Uint8Array {
	// A Buffer's own slice shares memory, so the copy is constructed rather than sliced.
	const copy = new Uint8Array(source)
	for (const [offset, value] of edits) copy[offset] = value
	return copy
}

/**
 * Builds a minimal RFC 2822 message from `headers` and `body` — each
 * `"Name: value"` line, a blank line, then the body, all CRLF-terminated —
 * returned as bytes through {@link asciiBytes}.
 */
export function buildEml(
	headers: ReadonlyArray<readonly [string, string]>,
	body: string,
): Uint8Array {
	const headerLines = headers.map(([name, value]) => `${name}: ${value}`).join('\r\n')
	const message = `${headerLines}\r\n\r\n${body}`
	return asciiBytes(message)
}

/**
 * Builds an eml whose body nests `multipart/mixed` parts `depth` levels
 * deep — a unique boundary per level (derived deterministically from the
 * level index, no randomness), CRLF line endings, innermost part is
 * `text/plain`. `depth` of `0` yields a plain (non-multipart) message.
 */
export function buildNestedMultipart(depth: number): Uint8Array {
	const levels = Array.from(
		{ length: Math.max(0, Math.floor(depth)) },
		(_, index) => depth - 1 - index,
	).reverse()
	const contentType =
		levels.length === 0 ? 'text/plain' : `multipart/mixed; boundary="level${levels[0]}"`
	const prefixes = levels.map((level, index) => {
		const next = levels[index + 1]
		const content = next === undefined ? 'text/plain' : `multipart/mixed; boundary="level${next}"`
		return `--level${level}\r\nContent-Type: ${content}\r\n\r\n`
	})
	const suffixes = levels.toReversed().map((level) => `\r\n--level${level}--`)
	return buildEml([['Content-Type', contentType]], [...prefixes, 'leaf', ...suffixes].join(''))
}

// Each row reads [title, multipart body, boundary, delimiter records as [start, end, final]],
// written from the RFC 2046 § 5.1.1 grammar.
export const DELIMITER_SCANS: ReadonlyArray<
	readonly [string, string, string, ReadonlyArray<readonly [number, number, boolean]>]
> = [
	['a body with no delimiter line', 'Hello, no delimiter.', 'b1', []],
	['an empty body', '', 'b1', []],
	['an empty boundary', '--\r\n--b1\r\n', '', []],
	['a boundary that holds a line feed', '--a\nb\r\n', 'a\nb', []],
	['a close delimiter alone', '--b1--', 'b1', [[0, 6, true]]],
	[
		'an open delimiter then a close delimiter',
		'--b1\r\n--b1--\r\n',
		'b1',
		[
			[0, 6, false],
			[4, 14, true],
		],
	],
	[
		'a preamble before the first delimiter',
		'pre\r\n--b1\r\nA\r\n--b1--',
		'b1',
		[
			[3, 11, false],
			[12, 20, true],
		],
	],
	['a line that extends the boundary', '--b1x\r\n--b1\r\n', 'b1', [[5, 13, false]]],
	['a boundary that does not start a line', 'A --b1\r\n', 'b1', []],
	[
		'transport padding after each delimiter',
		'--b1 \t\r\nA\r\n--b1-- \t\r\n',
		'b1',
		[
			[0, 8, false],
			[9, 21, true],
		],
	],
	[
		'bare LF line ends',
		'--b1\nA\n--b1--\n',
		'b1',
		[
			[0, 5, false],
			[6, 14, true],
		],
	],
	['an open delimiter at the body end', '--b1', 'b1', [[0, 4, false]]],
	['nothing after the close delimiter', '--b1--\r\n--b1\r\n', 'b1', [[0, 8, true]]],
]

// Each row reads [title, container headers, container body, expected text, expected attachment
// bodies]; `\xe9` and `\xc3\xa9` write the bytes of a non-UTF-8 and a UTF-8 `é`.
export const CHILDLESS_CONTAINERS: ReadonlyArray<
	readonly [string, ReadonlyArray<readonly [string, string]>, string, string, readonly string[]]
> = [
	[
		'a body with no delimiter line as text',
		[['Content-Type', 'multipart/alternative; boundary="b1"']],
		'Hello, the body has no delimiter.',
		'Hello, the body has no delimiter.',
		[],
	],
	[
		'a type with no boundary as text',
		[['Content-Type', 'multipart/mixed']],
		'Hello, no boundary parameter.',
		'Hello, no boundary parameter.',
		[],
	],
	['an empty body as no text', [['Content-Type', 'multipart/mixed; boundary="b1"']], '', '', []],
	[
		'delimiters that enclose nothing as no content',
		[['Content-Type', 'multipart/mixed; boundary="b1"']],
		'--b1\r\n--b1--\r\n',
		'',
		[],
	],
	[
		'a close delimiter alone as no content',
		[['Content-Type', 'multipart/mixed; boundary="b1"']],
		'--b1--\r\n',
		'',
		[],
	],
	[
		'a body that opens with a header-shaped line unchanged',
		[['Content-Type', 'multipart/mixed']],
		'Subject: not a header\r\nrest',
		'Subject: not a header\r\nrest',
		[],
	],
	[
		'a body that is not strict UTF-8 in windows-1252',
		[['Content-Type', 'multipart/mixed']],
		'Caf\xe9',
		'Café',
		[],
	],
	[
		'a strict UTF-8 body in UTF-8',
		[['Content-Type', 'multipart/mixed']],
		'Caf\xc3\xa9',
		'Café',
		[],
	],
	[
		'a body in its charset parameter',
		[['Content-Type', 'multipart/mixed; charset=iso-8859-2']],
		'\xb1',
		'ą',
		[],
	],
	[
		'a body under its transfer encoding',
		[
			['Content-Type', 'multipart/mixed'],
			['Content-Transfer-Encoding', 'base64'],
		],
		'Q2Fmw6k=',
		'Café',
		[],
	],
	[
		'an attached container whose delimiters enclose nothing as no content',
		[
			['Content-Type', 'multipart/mixed; boundary="b1"'],
			['Content-Disposition', 'attachment'],
		],
		'--b1\r\n--b1--\r\n',
		'',
		[],
	],
	[
		'a non-multipart type that names a boundary as text',
		[['Content-Type', 'text/plain; boundary="b"']],
		'--b\r\nwhole body\r\n--b--\r\n',
		'--b\r\nwhole body\r\n--b--\r\n',
		[],
	],
	[
		'a boundary that holds a line feed as text',
		[['Content-Type', "multipart/mixed; boundary*=utf-8''a%0Ab"]],
		'--a\nb\r\nX\r\n--a\nb--\r\n',
		'--a\nb\r\nX\r\n--a\nb--\r\n',
		[],
	],
	[
		'an attached container as one attachment with its exact bytes',
		[
			['Content-Type', 'multipart/mixed; boundary="b1"'],
			['Content-Disposition', 'attachment'],
		],
		'Hello, the body has no delimiter.',
		'',
		['Hello, the body has no delimiter.'],
	],
]

// Each row reads [title, root headers, root body, expected text].
export const NESTED_CONTAINERS: ReadonlyArray<
	readonly [string, ReadonlyArray<readonly [string, string]>, string, string]
> = [
	[
		'an inner undelimited container inside a delimited one',
		[['Content-Type', 'multipart/mixed; boundary="o"']],
		'--o\r\nContent-Type: text/plain\r\n\r\nouter\r\n' +
			'--o\r\nContent-Type: multipart/alternative; boundary="i"\r\n\r\ninner words\r\n--o--',
		'outerinner words',
	],
	[
		'an inner container with no boundary inside a delimited one',
		[['Content-Type', 'multipart/mixed; boundary="U"']],
		'--U\r\nContent-Type: text/plain\r\n\r\nbody\r\n' +
			'--U\r\nContent-Type: multipart/mixed\r\n\r\nDATA\r\n--U--',
		'bodyDATA',
	],
]

/** Provides an attachment-shaped class instance for guard rejection. */
export class MatchingAttachment {
	name = 'file.txt'
	mimeType = 'text/plain'
	bytes = new Uint8Array([1, 2, 3, 4])
}

/** Returns the supplied bytes for a binary provider. */
export function readPayload(payload: Uint8Array): Uint8Array {
	return payload
}

/** Returns a single byte for a binary provider. */
export function readByte(): Uint8Array {
	return new Uint8Array([1])
}

/** Copies bytes into an independent array buffer. */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
	const buffer = new ArrayBuffer(bytes.byteLength)
	new Uint8Array(buffer).set(bytes)
	return buffer
}

/** Copies bytes into a view with a nonzero byte offset. */
export function withByteOffset(bytes: Uint8Array, offset: number): Uint8Array {
	const backing = new Uint8Array(offset + bytes.byteLength + 8)
	backing.set(bytes, offset)
	return new Uint8Array(backing.buffer, offset, bytes.byteLength)
}

/** Reads the sector size indicated by a CFB header. */
export function bigBlockSizeOf(bytes: Uint8Array): number {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	const mark = view.getUint8(30)
	return mark === MSG_L_BIG_BLOCK_MARK ? MSG_L_BIG_BLOCK_SIZE : MSG_SECTOR_SIZE
}
