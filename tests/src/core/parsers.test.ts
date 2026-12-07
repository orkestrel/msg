import type { MIMEPart } from '@src/core'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import {
	EML_MAX_BYTES,
	isMSGError,
	MIME_MAX_DEPTH,
	MIME_MAX_HEADER_BYTES,
	MSG_FILE_HEADER,
	parseContentId,
	parseEML,
	parseMIMEPart,
} from '@src/core'
import { captureError, requireValue } from '@orkestrel/test'
import { asciiBytes, buildEml, buildNestedMultipart } from '../../setup.js'
import { WORKSPACE_ROOT, readFixture } from '../../setupServer.js'

// parsers.ts holds parseMIMEPart, the recursive bytes-to-MIMEPart coercion MSG.ts's
// construction path composes. Full end-to-end parsing behavior lives in MSG.test.ts.
// `asciiBytes` writes each character as the byte of its code unit.

const MIXED = [['Content-Type', 'multipart/mixed; boundary="XYZ"']] as const
const EVERY_BYTE = String.fromCharCode(...Array.from({ length: 256 }, (_, index) => index))
const ENCLOSED = 'Subject: Inner\r\nContent-Type: text/plain\r\n\r\ninner text'
const ENCLOSED_TYPES: readonly string[] = [
	'message/rfc822',
	'message/global',
	'Message/RFC822; x-note=forwarded',
	'message/rfc822 (forwarded)',
]
// Each row reads [transfer encoding, the encoded form of a message whose subject is 'Café'].
const ENCLOSED_ENCODINGS: ReadonlyArray<readonly [string, string]> = [
	['base64', btoa('Subject: Caf\xc3\xa9\r\n\r\ninner text').replace(/(.{20})/g, '$1\r\n')],
	['quoted-printable', 'Subject: Caf=C3=A9\r\n\r\ninner =\r\ntext'],
	['8bit', 'Subject: Caf\xc3\xa9\r\n\r\ninner text'],
]

// Each row reads [title, multipart body, expected child bodies].
const DELIMITER_RULES: ReadonlyArray<readonly [string, string, readonly string[]]> = [
	[
		'ignores the preamble and the epilogue',
		'preamble text\r\n--XYZ\r\n\r\nA\r\n--XYZ--\r\nepilogue text\r\n--XYZ\r\n\r\nB',
		['A'],
	],
	['skips an empty part', '--XYZ\r\n--XYZ\r\n\r\nA\r\n--XYZ--', ['A']],
	[
		'ends the last part at the body end when the close delimiter is missing',
		'--XYZ\r\n\r\nA\r\nB',
		['A\r\nB'],
	],
	[
		'accepts transport padding after a delimiter',
		'--XYZ \t\r\n\r\nA\r\n--XYZ-- \t\r\nafter',
		['A'],
	],
	[
		'keeps a line that extends the boundary',
		'--XYZ\r\n\r\nA\r\n--XYZW\r\nB\r\n--XYZ--',
		['A\r\n--XYZW\r\nB'],
	],
	['keeps a boundary that does not start a line', '--XYZ\r\n\r\nA --XYZ\r\n--XYZ--', ['A --XYZ']],
	[
		'excludes only the line end before a delimiter',
		'--XYZ\r\n\r\nA\r\n\r\n--XYZ\r\n\r\nB\n\n--XYZ--',
		['A\r\n', 'B\n'],
	],
	['splits at bare LF delimiter lines', '--XYZ\n\nA\n--XYZ\n\nB\n--XYZ--\n', ['A', 'B']],
	['reads a close delimiter at the body end', '--XYZ\r\n\r\nA\r\n--XYZ--', ['A']],
	[
		'reads an open delimiter at the body end as an empty last part',
		'--XYZ\r\n\r\nA\r\n--XYZ',
		['A'],
	],
]

// Each row reads [title, raw message, expected subject, expected body].
const HEADER_RULES: ReadonlyArray<readonly [string, Uint8Array, string | undefined, string]> = [
	[
		'ends the header block at a CRLF empty line',
		asciiBytes('Subject: Hi\r\n\r\nBody'),
		'Hi',
		'Body',
	],
	[
		'ends the header block at a bare LF empty line',
		asciiBytes('Subject: Hi\n\nBody'),
		'Hi',
		'Body',
	],
	['reads a header-only input with an empty body', asciiBytes('Subject: Hi\r\n'), 'Hi', ''],
	[
		'reads an opening empty line as an empty header block',
		asciiBytes('\r\nSubject: Hi'),
		undefined,
		'Subject: Hi',
	],
	['reads empty input as an empty part', new Uint8Array(0), undefined, ''],
	[
		'decodes a strict UTF-8 header block as UTF-8',
		new TextEncoder().encode('Subject: Café €\r\n\r\nx'),
		'Café €',
		'x',
	],
	[
		'decodes a header block that is not strict UTF-8 as windows-1252',
		asciiBytes('Subject: Caf\xe9 \x80\r\n\r\nx'),
		'Café €',
		'x',
	],
]

// Each row reads [title, URL, expected id].
const CONTENT_ID_RULES: ReadonlyArray<readonly [string, string, string | undefined]> = [
	['the text after the scheme', 'cid:logo@example.test', 'logo@example.test'],
	['the id in its own case', 'cid:Logo@Example.test', 'Logo@Example.test'],
	['a percent-encoded id decoded', 'cid:%61@x', 'a@x'],
	['a percent-encoded UTF-8 id decoded', 'cid:caf%C3%A9@x', 'café@x'],
	['an uppercase scheme', 'CID:logo%40example.test', 'logo@example.test'],
	['a mixed-case scheme', 'Cid:a@x', 'a@x'],
	['a character reference in the scheme', 'c&#105;d:logo@example.test', 'logo@example.test'],
	['a scheme after leading whitespace', ' \tcid:a@x', 'a@x'],
	['no id for a relative URL', 'logo.png', undefined],
	['no id for a relative path holding the scheme', './cid:a@x', undefined],
	['no id for another scheme', 'https://example.test/cid:a@x', undefined],
	['no id for a scheme that ends in cid', 'xcid:a@x', undefined],
	['no id for a refused scheme', 'data:image/png;base64,AAAA', undefined],
	['no id for an empty id', 'cid:', undefined],
	['no id for an id whose bytes are not UTF-8', 'cid:%E9@x', undefined],
	['no id for an empty value', '', undefined],
]

describe('parseContentId', () => {
	it.each(CONTENT_ID_RULES)('reads %s', (_title, url, expected) => {
		expect(parseContentId(url)).toBe(expected)
	})
})

describe('parseMIMEPart', () => {
	it('parses a small multipart message into its child parts', () => {
		const raw = buildEml(
			MIXED,
			'--XYZ\r\nContent-Type: text/plain\r\n\r\nHello\r\n--XYZ\r\nContent-Type: text/html\r\n\r\n<p>Hi</p>\r\n--XYZ--',
		)

		const part = parseMIMEPart(raw)

		expect(part.parts).toHaveLength(2)
		expect(part.parts[0]?.headers.get('content-type')?.value).toBe('text/plain')
		expect(part.parts[0]?.body).toEqual(asciiBytes('Hello'))
		expect(part.parts[1]?.headers.get('content-type')?.value).toBe('text/html')
		expect(part.parts[1]?.body).toEqual(asciiBytes('<p>Hi</p>'))
	})

	it('parses a non-multipart message with an empty parts list', () => {
		const part = parseMIMEPart(buildEml([['Content-Type', 'text/plain']], 'just text'))
		expect(part.parts).toEqual([])
		expect(part.body).toEqual(asciiBytes('just text'))
	})

	it('keeps every byte value of a binary part', () => {
		const raw = buildEml(
			MIXED,
			`--XYZ\r\nContent-Type: application/octet-stream\r\n\r\n${EVERY_BYTE}\r\n--XYZ--\r\n`,
		)
		expect(parseMIMEPart(raw).parts[0]?.body).toEqual(asciiBytes(EVERY_BYTE))
	})

	it('keeps every byte value of a single-part body, CR bytes included', () => {
		const part = parseMIMEPart(buildEml([['Content-Type', 'application/octet-stream']], EVERY_BYTE))
		expect(part.body).toEqual(asciiBytes(EVERY_BYTE))
	})

	it('keeps CRLF line ends inside a part and LF line ends in its bare LF twin', () => {
		const crlf = parseMIMEPart(buildEml(MIXED, '--XYZ\r\n\r\nLine one\r\nLine two\r\n--XYZ--'))
		const lf = parseMIMEPart(
			asciiBytes(`Content-Type: ${MIXED[0][1]}\n\n--XYZ\n\nLine one\nLine two\n--XYZ--`),
		)
		expect(crlf.parts[0]?.body).toEqual(asciiBytes('Line one\r\nLine two'))
		expect(lf.parts[0]?.body).toEqual(asciiBytes('Line one\nLine two'))
	})

	it.each(DELIMITER_RULES)(
		'follows RFC 2046 delimiter lines as it %s',
		(_title, body, expected) => {
			const part = parseMIMEPart(buildEml(MIXED, body))
			expect(part.parts.map((child) => Array.from(child.body))).toEqual(
				expected.map((text) => Array.from(asciiBytes(text))),
			)
		},
	)

	it.each(HEADER_RULES)(
		'splits the header block from the body as it %s',
		(_title, raw, subject, body) => {
			const part = parseMIMEPart(raw)
			expect(part.headers.get('subject')?.value).toBe(subject)
			expect(part.body).toEqual(asciiBytes(body))
		},
	)

	it('returns every body as a view over the input bytes, the container body included', () => {
		const raw = buildEml(MIXED, '--XYZ\r\n\r\nA\r\n--XYZ--')
		const part = parseMIMEPart(raw)
		const child = requireValue(part.parts[0])
		expect(part.body.buffer).toBe(raw.buffer)
		expect(part.body.byteOffset).toBe(`Content-Type: ${MIXED[0][1]}\r\n\r\n`.length)
		expect(part.body).toEqual(asciiBytes('--XYZ\r\n\r\nA\r\n--XYZ--'))
		expect(child.body.buffer).toBe(raw.buffer)
	})

	it('splits at a quoted boundary that holds a semicolon', () => {
		const raw = buildEml(
			[['Content-Type', 'multipart/mixed; boundary="a;b"; charset=utf-8']],
			'--a;b\r\n\r\nA\r\n--a;b--',
		)
		expect(parseMIMEPart(raw).parts.map((child) => Array.from(child.body))).toEqual([[0x41]])
	})

	it('returns no children for an RFC 2231 boundary that holds a line feed', () => {
		const body = '--a\nb\r\nA\r\n--a\nb--'
		const part = parseMIMEPart(
			buildEml([['Content-Type', "multipart/mixed; boundary*=utf-8''a%0Ab"]], body),
		)
		expect(part.parts).toEqual([])
		expect(part.body).toEqual(asciiBytes(body))
	})

	it('parses nested multipart parts recursively', () => {
		const raw = buildEml(
			MIXED,
			'--XYZ\r\nContent-Type: multipart/alternative; boundary=IN\r\n\r\n--IN\r\n\r\nA\r\n--IN\r\n\r\nB\r\n--IN--\r\n--XYZ--',
		)
		const inner = requireValue(parseMIMEPart(raw).parts[0])
		expect(inner.parts.map((child) => Array.from(child.body))).toEqual([[0x41], [0x42]])
	})

	it.each([
		['an empty boundary', 'multipart/mixed; boundary=""'],
		['no boundary', 'multipart/mixed'],
		['a boundary on a non-multipart type', 'text/plain; boundary="XYZ"'],
	])('returns no children for %s', (_title, contentType) => {
		const body = '--\r\n\r\nA\r\n--XYZ\r\n\r\nB\r\n--XYZ--\r\n----'
		const part = parseMIMEPart(buildEml([['Content-Type', contentType]], body))
		expect(part.parts).toEqual([])
		expect(part.body).toEqual(asciiBytes(body))
	})

	it.each([-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])(
		'throws MSGError RANGE for the depth %s',
		(depth) => {
			const thrown = captureError(() => parseMIMEPart(asciiBytes('Subject: Hi\r\n\r\nx'), depth))
			expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
			expect(isMSGError(thrown) && thrown.context?.depth).toBe(depth)
		},
	)

	it('throws MSGError RANGE for bytes past EML_MAX_BYTES', () => {
		const thrown = captureError(() => parseMIMEPart(new Uint8Array(EML_MAX_BYTES + 1)))
		expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
		expect(isMSGError(thrown) && thrown.context?.byteLength).toBe(EML_MAX_BYTES + 1)
	})

	it('parses bytes at EML_MAX_BYTES', () => {
		const bytes = new Uint8Array(EML_MAX_BYTES)
		bytes.set(asciiBytes('\r\n'))
		expect(parseMIMEPart(bytes).body.length).toBe(EML_MAX_BYTES - 2)
	})

	// `Subject: ` and the field's CRLF take 11 of the header block's bytes.
	it('throws MSGError RANGE for a header block one byte past MIME_MAX_HEADER_BYTES', () => {
		const raw = buildEml([['Subject', 'a'.repeat(MIME_MAX_HEADER_BYTES - 10)]], 'Body')
		const thrown = captureError(() => parseMIMEPart(raw))
		expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
		expect(isMSGError(thrown) && thrown.context).toEqual({
			byteLength: MIME_MAX_HEADER_BYTES + 1,
			max: MIME_MAX_HEADER_BYTES,
		})
	})

	it('parses a header block at MIME_MAX_HEADER_BYTES and returns its whole value', () => {
		const value = 'a'.repeat(MIME_MAX_HEADER_BYTES - 11)
		const part = parseMIMEPart(buildEml([['Subject', value]], 'Body'))
		expect(part.headers.get('subject')?.value).toBe(value)
		expect(part.body).toEqual(asciiBytes('Body'))
	})

	it('parses a short header block whose body passes MIME_MAX_HEADER_BYTES', () => {
		const part = parseMIMEPart(buildEml([['Subject', 'Hi']], 'a'.repeat(MIME_MAX_HEADER_BYTES + 1)))
		expect(part.headers.get('subject')?.value).toBe('Hi')
		expect(part.body.length).toBe(MIME_MAX_HEADER_BYTES + 1)
	})

	it('throws MSGError RANGE for a part with no blank line whose bytes pass MIME_MAX_HEADER_BYTES', () => {
		const thrown = captureError(() =>
			parseMIMEPart(asciiBytes(`Subject: ${'a'.repeat(MIME_MAX_HEADER_BYTES)}`)),
		)
		expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
		expect(isMSGError(thrown) && thrown.context?.byteLength).toBe(MIME_MAX_HEADER_BYTES + 9)
	})

	it('throws MSGError RANGE for an enclosed message whose header block passes MIME_MAX_HEADER_BYTES', () => {
		const inner = `Subject: ${'a'.repeat(MIME_MAX_HEADER_BYTES - 10)}\r\n\r\nBody`
		const thrown = captureError(() =>
			parseMIMEPart(buildEml([['Content-Type', 'message/rfc822']], inner)),
		)
		expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
		expect(isMSGError(thrown) && thrown.context?.byteLength).toBe(MIME_MAX_HEADER_BYTES + 1)
	})

	it('splits at a boundary shaped like an encoded word, read literally (RFC 2047 § 5)', () => {
		const boundary = '=?utf-8?q?mix?='
		const raw = buildEml(
			[['Content-Type', `multipart/mixed; boundary="${boundary}"`]],
			`--${boundary}\r\nContent-Type: text/plain\r\n\r\nHello\r\n--${boundary}--`,
		)
		expect(parseMIMEPart(raw).parts.map((part) => part.body)).toEqual([asciiBytes('Hello')])
	})

	it('parses nesting at the maximum depth', () => {
		expect(() => parseMIMEPart(buildNestedMultipart(MIME_MAX_DEPTH))).not.toThrow()
	})

	it('throws MSGError CYCLE when nesting exceeds the maximum depth', () => {
		const thrown = captureError(() => parseMIMEPart(buildNestedMultipart(MIME_MAX_DEPTH + 1)))

		expect(isMSGError(thrown)).toBe(true)
		expect(isMSGError(thrown) && thrown.code).toBe('CYCLE')
	})

	it('parses a message/rfc822 body as its one child, a view over the input', () => {
		const raw = buildEml([['Content-Type', 'message/rfc822']], ENCLOSED)
		const part = parseMIMEPart(raw)
		const child = requireValue(part.parts[0])

		expect(part.parts).toHaveLength(1)
		expect(part.body).toEqual(asciiBytes(ENCLOSED))
		expect(child.headers.get('subject')?.value).toBe('Inner')
		expect(child.body).toEqual(asciiBytes('inner text'))
		expect(child.body.buffer).toBe(raw.buffer)
	})

	it.each(ENCLOSED_TYPES)('reads %s as an enclosing type', (contentType) => {
		const part = parseMIMEPart(buildEml([['Content-Type', contentType]], ENCLOSED))
		expect(part.parts.map((child) => child.headers.get('subject')?.value)).toEqual(['Inner'])
	})

	it.each(ENCLOSED_ENCODINGS)(
		'parses a message/global body after its %s transfer decoding',
		(encoding, body) => {
			const part = parseMIMEPart(
				buildEml(
					[
						['Content-Type', 'message/global'],
						['Content-Transfer-Encoding', encoding],
					],
					body,
				),
			)
			const child = requireValue(part.parts[0])
			expect(part.body).toEqual(asciiBytes(body))
			expect(child.headers.get('subject')?.value).toBe('Café')
			expect(child.body).toEqual(asciiBytes('inner text'))
		},
	)

	it('parses a base64 message/rfc822 body after decoding it', () => {
		const part = parseMIMEPart(
			buildEml(
				[
					['Content-Type', 'message/rfc822'],
					['Content-Transfer-Encoding', 'BASE64'],
				],
				btoa(ENCLOSED),
			),
		)
		expect(part.parts.map((child) => child.headers.get('subject')?.value)).toEqual(['Inner'])
	})

	it.each([
		['an empty body', '7bit', ''],
		['a base64 body that decodes to no byte', 'base64', ' \r\n=\r\n'],
	])('gives an enclosing part no child for %s', (_title, encoding, body) => {
		const part = parseMIMEPart(
			buildEml(
				[
					['Content-Type', 'message/rfc822'],
					['Content-Transfer-Encoding', encoding],
				],
				body,
			),
		)
		expect(part.parts).toEqual([])
		expect(part.body).toEqual(asciiBytes(body))
	})

	it.each(['message/partial; id="a"; number=1', 'message/external-body; access-type=URL'])(
		'gives a %s part no child',
		(contentType) => {
			const part = parseMIMEPart(buildEml([['Content-Type', contentType]], ENCLOSED))
			expect(part.parts).toEqual([])
		},
	)

	it('reads a truncated enclosed message as headers with an empty body', () => {
		const part = parseMIMEPart(
			buildEml([['Content-Type', 'message/rfc822']], 'Subject: Cut\r\nFrom: cut@exa'),
		)
		const child = requireValue(part.parts[0])
		expect(child.headers.get('subject')?.value).toBe('Cut')
		expect(child.body).toEqual(new Uint8Array(0))
	})

	it('parses enclosure nesting at the maximum depth', () => {
		const opening = 'Content-Type: message/rfc822\r\n\r\n'.repeat(MIME_MAX_DEPTH)
		const deepest = Array.from({ length: MIME_MAX_DEPTH }).reduce<MIMEPart>(
			(part) => requireValue(part.parts[0]),
			parseMIMEPart(asciiBytes(`${opening}Subject: Deep\r\n\r\nleaf`)),
		)
		expect(deepest.headers.get('subject')?.value).toBe('Deep')
	})

	it.each([
		['enclosure alone', 'Content-Type: message/rfc822\r\n\r\n'.repeat(MIME_MAX_DEPTH + 1)],
		[
			'enclosure under multipart nesting',
			[
				...Array.from(
					{ length: MIME_MAX_DEPTH },
					(_, level) =>
						`Content-Type: multipart/mixed; boundary="L${level}"\r\n\r\n--L${level}\r\n`,
				),
				'Content-Type: message/rfc822\r\n\r\n',
			].join(''),
		],
	])('throws MSGError CYCLE when %s nests past the maximum depth', (_title, opening) => {
		const thrown = captureError(() => parseMIMEPart(asciiBytes(`${opening}Subject: Deep\r\n\r\nx`)))
		expect(isMSGError(thrown) && thrown.code).toBe('CYCLE')
		expect(isMSGError(thrown) && thrown.context?.depth).toBe(MIME_MAX_DEPTH + 1)
	})
})

describe('parseEML', () => {
	const related = new Uint8Array(
		readFileSync(join(WORKSPACE_ROOT, 'tests', 'fixtures', 'related.eml')),
	)

	it('parses the real related.eml fixture into an EmailChain', () => {
		const chain = parseEML(related)
		expect(chain?.format).toBe('eml')
		expect(chain?.messages).toHaveLength(1)
		expect(chain?.messages[0]?.subject).toBe('Quarterly report')
		expect(chain?.messages[0]?.from).toBe('Ada Lovelace <ada@example.test>')
	})

	it('parses multipart messages and enclosed RFC 822 messages from string or bytes', () => {
		const enclosed = 'From: inner@example.test\r\nSubject: Inner\r\n\r\ninner text'
		const eml =
			'From: outer@example.test\r\nSubject: Outer\r\n' +
			'Content-Type: multipart/mixed; boundary="B"\r\n\r\n' +
			'--B\r\nContent-Type: text/plain\r\n\r\nouter text\r\n' +
			`--B\r\nContent-Type: message/rfc822\r\n\r\n${enclosed}\r\n--B--`

		const fromString = parseEML(eml)
		const fromBytes = parseEML(asciiBytes(eml))
		expect(fromString).toStrictEqual(fromBytes)
		expect(fromString?.messages.map((message) => message.subject)).toEqual(['Outer', 'Inner'])
	})

	it('accepts header-only input and proofs via Message-ID or MIME-Version plus Content-Type', () => {
		const byMessageId = parseEML('Subject: Status\r\nMessage-ID: <123@example.test>')
		const byMime = parseEML('MIME-Version: 1.0 (mail)\r\nContent-Type: text/plain\r\n\r\nHello')
		const folded = parseEML('From: Alice\r\n <alice@example.test>\r\nSubject: Folded\r\n\r\nBody')

		expect(byMessageId?.messages[0]?.subject).toBe('Status')
		expect(byMime?.messages[0]?.text).toBe('Hello')
		expect(folded?.messages[0]?.from).toBe('Alice <alice@example.test>')
	})

	it('returns undefined for prose, HTTP, SSE, YAML, JSON, and non-email headers', () => {
		expect(parseEML('From: Alice\nSubject: Hi')).toBeUndefined()
		expect(parseEML('From: Alice\r\nSubject: Hi\r\n\r\nBody')).toBeUndefined()
		expect(
			parseEML('GET / HTTP/1.1\r\nHost: example.test\r\nFrom: a@example.test\r\n\r\n'),
		).toBeUndefined()
		expect(
			parseEML(
				'HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nDate: Mon, 01 Jan 2024 00:00:00 GMT\r\n\r\nok',
			),
		).toBeUndefined()
		expect(
			parseEML('Content-Type: application/json\r\nDate: Mon, 01 Jan 2024 00:00:00 GMT\r\n\r\n{}'),
		).toBeUndefined()
		expect(parseEML('event: message\ndata: {"a":1}\n\n')).toBeUndefined()
		expect(parseEML('from: alice@example.test\nto:\n  - bob@example.test')).toBeUndefined()
		expect(parseEML('{"from":"alice@example.test","subject":"Hi"}')).toBeUndefined()
		expect(parseEML('From : alice@example.test\r\nSubject: Hi\r\n\r\nBody')).toBeUndefined()
		expect(parseEML(' From: alice@example.test\r\nSubject: Hi\r\n\r\nBody')).toBeUndefined()
		expect(parseEML('---')).toBeUndefined()
		expect(parseEML('> quote')).toBeUndefined()
	})

	it('returns undefined for CFB bytes, NUL bytes, empty input, oversized blocks, and deep cycles', () => {
		expect(parseEML(readFixture('test.msg'))).toBeUndefined()
		expect(parseEML(Uint8Array.from(MSG_FILE_HEADER))).toBeUndefined()
		expect(parseEML('')).toBeUndefined()
		expect(parseEML(new Uint8Array(0))).toBeUndefined()
		expect(parseEML('From: a@example.test\0\r\nSubject: Hi\r\n\r\nBody')).toBeUndefined()
		expect(
			parseEML(`From: a@example.test\r\nSubject: ${'x'.repeat(MIME_MAX_HEADER_BYTES)}\r\n\r\n`),
		).toBeUndefined()
		const deep =
			'From: a@example.test\r\n' +
			'Content-Type: message/rfc822\r\n\r\n'.repeat(MIME_MAX_DEPTH + 1) +
			'Subject: Deep\r\n\r\nleaf'
		expect(parseEML(deep)).toBeUndefined()
	})

	it('returns undefined for detached and resized out-of-bounds buffers without throwing', () => {
		const detached = asciiBytes('From: a@example.test\r\nSubject: Hi\r\n\r\nBody')
		structuredClone(detached.buffer, { transfer: [detached.buffer] })

		const resizable = new ArrayBuffer(64, { maxByteLength: 64 })
		const resizedView = new Uint8Array(resizable, 32, 32)
		resizable.resize(8)

		expect(parseEML(detached)).toBeUndefined()
		expect(parseEML(resizedView)).toBeUndefined()
	})
})
