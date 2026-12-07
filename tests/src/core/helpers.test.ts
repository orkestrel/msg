import type { HTMLDocument } from '@orkestrel/html'
import type { EmailMessage, MIMEPart } from '@src/core'
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodeBase64, decodeUTF16LE, encodeUTF8 } from '@orkestrel/codec'
import { parseDocument, renderHTML } from '@orkestrel/html'
import {
	burnCFB,
	collectMessages,
	extractMessage,
	messageToHTML,
	scanContentIds,
	rewriteImageSources,
	matchesEML,
	matchesMSG,
	MSG,
	MSG_CATEGORY_DOCUMENT,
	MSG_CATEGORY_ROOT,
	MSG_CODEPAGES,
	MSG_HEADER_PROPERTY_START_OFFSET,
	MSG_HEADER_XBAT_COUNT_OFFSET,
	MSG_HEADER_XBAT_START_OFFSET,
	MIME_BASE64_VALUES,
	RTF_COMPRESSED_MAGIC,
	RTF_CRC_TABLE,
	RTF_DICTIONARY,
	RTF_MAX_BYTES,
	RTF_MAX_DEPTH,
	RTF_UNCOMPRESSED_MAGIC,
	resolveCodepage,
	resolveCharset,
	decompressRTF,
	extractRTFHTML,
	MSG_FILE_HEADER,
	truncateAtNull,
	readUTF16String,
	decodeText,
	FALLBACK_ATTACHMENT_NAME,
	HOST_MAX_STRING_LENGTH,
	HOST_MAX_UTF16_BYTES,
	MIME_MAX_HEADER_BYTES,
	HTML_MAX_LENGTH,
	HTML_MAX_OPENERS,
	supportsEncoding,
	inferCharset,
	decodeMIMEBase64,
	decodeQuotedPrintable,
	fileTimeToUTCString,
	toHexLower,
	readMicrosoftUUID,
	roundUpToMultiple,
	computeSectors,
	computePaddedLength,
	compareCFBName,
	detectFormat,
	scanDelimiters,
	requireMIMEHeaderLength,
	scanSeparators,
	removeComments,
	unquoteText,
	decodePercentEncoding,
	extractMIMEHeader,
	extractMIMEHeaders,
	decodeMIMEEncoding,
	decodeMIMEText,
	decodeMIMEWords,
	formatEmailAddress,
	extractAddresses,
	inferExtension,
	isMSGError,
	parseEML,
	parseMIMEPart,
} from '@src/core'
import { captureError, requireValue } from '@orkestrel/test'
import {
	asciiBytes,
	buildEml,
	CHILDLESS_CONTAINERS,
	DELIMITER_SCANS,
	NESTED_CONTAINERS,
	patchBytes,
} from '../../setup.js'
import {
	BOUND_BUDGET,
	WORKSPACE_ROOT,
	buildCompressedRTF,
	frameCompressedRTF,
	locateFATEntry,
	readFixture,
} from '../../setupServer.js'

// helpers.ts is the root-level exported utility surface for @src/core — the pure
// leaves `.claude/rules/architecture.md` § Functions and orchestration places there,
// with no instance state. Each exported helper gets its own describe block covering
// happy path, edge cases, and error paths. `asciiBytes` writes each character as the
// byte of its code unit, so a `\xNN` escape in its text is the byte 0xNN.

const HELLO = [104, 101, 108, 108, 111]
const REPLACEMENT = String.fromCodePoint(0xfffd)

const EMPTY_MESSAGE: EmailMessage = Object.freeze({
	from: '',
	to: [],
	cc: [],
	subject: '',
	date: undefined,
	text: '',
	html: '',
	attachments: [],
})
const CHART_URL = 'blob:https://app.example.test/0f3c'
// A hand-built document whose attribute names keep the uppercase the parser would fold.
const UPPERCASE_SOURCES: HTMLDocument = {
	category: 'document',
	children: [
		{
			category: 'element',
			name: 'img',
			attributes: [
				{ name: 'SRC', value: 'cid:chart@example.test' },
				{ name: 'alt', value: 'Chart' },
			],
			children: [],
		},
		{
			category: 'element',
			name: 'img',
			attributes: [{ name: 'Src', value: 'https://tracker.example.test/p.gif' }],
			children: [],
		},
	],
}

// Each row reads [encoded text, decoded text], both as one byte per character.
const QUOTED_PRINTABLE_RULES: ReadonlyArray<readonly [string, string]> = [
	['=41=42', 'AB'],
	['=e9=c3', '\xe9\xc3'],
	['=C3=a9', '\xc3\xa9'],
	['=0D=0A', '\r\n'],
	['==41', '=A'],
	['a=\r\nb', 'ab'],
	['a=\nb', 'ab'],
	['a= \t\r\nb', 'ab'],
	['a=\t \nb', 'ab'],
	['=\r\n', ''],
	['a \t\r\nb', 'a\r\nb'],
	['a \nb', 'a\nb'],
	['a\t\r\nb', 'a\r\nb'],
	['a \t=\r\nb', 'a \tb'],
	['a b\tc', 'a b\tc'],
	['a \r b', 'a \r b'],
	['a=3Gb', 'a=3Gb'],
	['a=G3', 'a=G3'],
	['a=', 'a='],
	['a=4', 'a=4'],
	['a= b', 'a= b'],
	['a= ', 'a= '],
	['a  ', 'a  '],
	['a=\rb', 'a=\rb'],
	['line\r\nnext\r\n', 'line\r\nnext\r\n'],
	['\x80\xff', '\x80\xff'],
	['', ''],
]

// Each row reads [charset, transfer encoding, body as one byte per character, decoded text].
const MIME_TEXT_CHARSETS: ReadonlyArray<readonly [string, string, string, string]> = [
	['iso-8859-1', '8bit', 'Caf\xe9 \x93q\x94', 'Café “q”'],
	['koi8-r', 'base64', '8NLJ18XU', 'Привет'],
	['utf-8', '8bit', '\xe2\x82\x41\xc0\x80\xed\xa0\x80', `${REPLACEMENT}A${REPLACEMENT.repeat(5)}`],
	['shift_jis', '8bit', '\x82\xb1\x82\xf1\x82\xc9\x82\xbf\x82\xcd', 'こんにちは'],
	['iso-2022-jp', '7bit', '\x1b$B$3$s$K$A$O\x1b(B', 'こんにちは'],
	['UTF-8', 'quoted-printable', 'Caf=C3=A9=\r\n!', 'Café!'],
	['windows-1251', 'binary', '\xcf\xf0\xe8\xe2\xe5\xf2', 'Привет'],
]

// Each row reads [title, Content-Disposition value, expected filename parameter].
const PARAMETER_RULES: ReadonlyArray<readonly [string, string, string | undefined]> = [
	[
		'reads an RFC 2231 extended value in its declared charset',
		"attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf",
		'résumé.pdf',
	],
	['reads a quoted value that holds a semicolon', 'attachment; filename="a;b.pdf"', 'a;b.pdf'],
	[
		'reads extended sections that split one character',
		"attachment; filename*0*=UTF-8''r%C3; filename*1*=%A9sum%C3%A9.pdf",
		'résumé.pdf',
	],
	[
		'reads sections given out of order in index order',
		"attachment; filename*1*=%A9sum%C3%A9.pdf; filename*0*=UTF-8''r%C3",
		'résumé.pdf',
	],
	[
		'joins plain quoted sections in index order',
		'attachment; filename*0="a;"; filename*1="b.pdf"',
		'a;b.pdf',
	],
	[
		'keeps the sections before a gap in the indices',
		'attachment; filename*0=one; filename*1=two; filename*3=four',
		'onetwo',
	],
	[
		'keeps section 0 beside the index 4294967296',
		'attachment; filename*0=a; filename*4294967296=b',
		'a',
	],
	['reads no value when no section 0 exists', 'attachment; filename*4294967296=b', undefined],
	[
		'prefers name* over a plain name given first',
		"attachment; filename=plain.pdf; filename*=UTF-8''r%C3%A9.pdf",
		'ré.pdf',
	],
	[
		'prefers name* over a plain name given after it',
		"attachment; filename*=UTF-8''r%C3%A9.pdf; filename=plain.pdf",
		'ré.pdf',
	],
	[
		'prefers sections over a plain name',
		'attachment; filename=plain.pdf; filename*0=a; filename*1=b',
		'ab',
	],
	[
		'keeps the first of two duplicate plain values',
		'attachment; filename=first.pdf; filename=second.pdf',
		'first.pdf',
	],
	[
		'keeps the first of two sections with one index',
		'attachment; filename*0=a; filename*0=b; filename*1=c',
		'ac',
	],
	[
		'decodes an RFC 2047 word inside a quoted value',
		'attachment; filename="=?UTF-8?B?csOpc3Vtw6kucGRm?="',
		'résumé.pdf',
	],
	[
		'drops the language of an extended value',
		"attachment; filename*=UTF-8'en'r%C3%A9.pdf",
		'ré.pdf',
	],
	[
		'decodes an extended value in a single-byte charset',
		"attachment; filename*=iso-8859-1''r%E9sum%E9.pdf",
		'résumé.pdf',
	],
	[
		'decodes in the inferred charset when the host refuses the declared one',
		"attachment; filename*=x-unknown''r%E9sum%E9.pdf",
		'résumé.pdf',
	],
	[
		'decodes in the inferred charset when the value names none',
		'attachment; filename*=r%C3%A9.pdf',
		'ré.pdf',
	],
	[
		'decodes in the inferred charset when the charset is empty',
		"attachment; filename*=''r%C3%A9.pdf",
		'ré.pdf',
	],
	[
		'keeps the percent sign of a plain section literal',
		"attachment; filename*0*=UTF-8''r%C3%A9; filename*1=100%.pdf",
		'ré100%.pdf',
	],
	[
		'keeps a hex escape of a plain section literal',
		"attachment; filename*0*=UTF-8''r%C3%A9; filename*1=100%41.pdf",
		'ré100%41.pdf',
	],
	[
		'prefers name* over sections',
		"attachment; filename*0=a; filename*=UTF-8''r%C3%A9.pdf; filename*1=b",
		'ré.pdf',
	],
	[
		'reads no charset when the value holds one quote',
		"attachment; filename*=koi8-r'%C1.pdf",
		"koi8-r'Á.pdf",
	],
	['keeps a malformed escape literal', "attachment; filename*=UTF-8''100%", '100%'],
	['resolves the quoted pairs of a quoted value', 'attachment; filename="a\\"b.pdf"', 'a"b.pdf'],
	['unquotes a quoted extended value', `attachment; filename*="UTF-8''r%C3%A9.pdf"`, 'ré.pdf'],
]

// Each row reads [title, text, separators, expected offsets].
const SEPARATOR_RULES: ReadonlyArray<readonly [string, string, string, readonly number[]]> = [
	['reports only the semicolons outside a quoted string', 'a; b="c;d"; e', ';', [1, 10]],
	['reports nothing after an escaped quote inside a quoted string', 'a="x\\";y"; b', ';', [9]],
	['reports nothing inside a nested comment', 'a (b (c;) d;) ; e', ';', [14]],
	['reports nothing after an escaped parenthesis in a comment', '(a\\)b;);c', ';', [7]],
	['reports nothing inside an angle-bracketed address', '<a;b@x>;c', ';', [7]],
	[
		'reports the delimiters of each top-level comment and no nested one',
		'(a(b)c)d(e)',
		'()',
		[0, 6, 8, 10],
	],
	['reports the delimiters of a top-level quoted string', 'x"a,b"y', '",', [1, 5]],
	['reports the brackets of an address and a stray closing bracket', 'a <b> c>', '<>', [2, 4, 7]],
	['reports a stray closing parenthesis at the top level', 'a);b', ';)', [1, 2]],
	['reads a quote inside a comment as text', '(a"b);c', ';', [5]],
	['reads a parenthesis inside a quoted string as text', '"a(b";c', ';', [5]],
	['reports nothing inside a quoted string that never closes', '"a;b', ';', []],
	['reports nothing inside a comment that never closes', '(a;b', ';', []],
	['reports nothing inside an angle bracket that never closes', '<a;b', ';', []],
	['reports nothing for empty text', '', ';', []],
]

// Each row reads [title, address list, expected entries].
const ADDRESS_RULES: ReadonlyArray<readonly [string, string, readonly string[]]> = [
	[
		'splits two mailboxes when a quoted display name holds a comma',
		'Team <team@example.test>, "Roe, Rick" <rick@example.test>',
		['Team <team@example.test>', 'Roe, Rick <rick@example.test>'],
	],
	[
		'reads the members of a group and drops its display name',
		'Team: a@x.test, b@x.test;',
		['a@x.test', 'b@x.test'],
	],
	['reads no entry from an empty group', 'undisclosed-recipients:;', []],
	['reads one mailbox when a comment holds a comma', 'rick@x.test (Roe, Rick)', ['rick@x.test']],
	['drops an obsolete route', '<@relay:rick@x.test>', ['rick@x.test']],
	[
		'drops a route of several domains',
		'Rick <@a.test,@b.test:rick@x.test>',
		['Rick <rick@x.test>'],
	],
	[
		'reads one mailbox when an encoded display name decodes to a comma',
		'=?UTF-8?Q?Roe=2C_Rick?= <r@x.test>',
		['Roe, Rick <r@x.test>'],
	],
	[
		'decodes an encoded word inside a quoted display name',
		'"=?UTF-8?Q?R=C3=AFck?=" <r@x.test>',
		['Rïck <r@x.test>'],
	],
	[
		'resolves the quoted pairs of a display name',
		'"Roe \\"R\\"" <r@x.test>',
		['Roe "R" <r@x.test>'],
	],
	['drops the comment of a display name', 'Rick (work) <r@x.test>', ['Rick <r@x.test>']],
	[
		'reads an angle bracket inside a quoted display name as text',
		'"a<b" <r@x.test>',
		['a<b <r@x.test>'],
	],
	['keeps the quotes of a quoted local part', '"a b"@x.test', ['"a b"@x.test']],
	[
		'keeps groups and mailboxes in list order',
		'a@x.test, G: b@x.test;, c@x.test',
		['a@x.test', 'b@x.test', 'c@x.test'],
	],
	[
		'reads the address to the end when an angle bracket never closes',
		'Jane <j@x.test',
		['Jane <j@x.test>'],
	],
	['reads no entry from empty list members', ' , ,', []],
	['reads no entry from empty text', '', []],
]

describe('readUTF16String', () => {
	it('reads a known UTF-16LE vector', () => {
		const bytes = new Uint8Array([0x48, 0x00, 0x69, 0x00]) // 'Hi'
		const view = new DataView(bytes.buffer)
		expect(readUTF16String(view, 0, 2)).toBe('Hi')
	})

	it('reads starting at a non-zero offset', () => {
		const bytes = new Uint8Array([0xff, 0xff, 0x41, 0x00, 0x42, 0x00])
		const view = new DataView(bytes.buffer)
		expect(readUTF16String(view, 2, 2)).toBe('AB')
	})

	it('reads inside a view that starts at a non-zero byte offset of its buffer', () => {
		const backing = new Uint8Array([0x00, 0x00, 0x00, 0x43, 0x00, 0x44, 0x00])
		expect(readUTF16String(new DataView(backing.buffer, 3, 4), 0, 2)).toBe('CD')
	})

	it('reads a view over a shared buffer', () => {
		const shared = new Uint8Array(new SharedArrayBuffer(4))
		shared.set([0x48, 0x00, 0x69, 0x00])
		expect(readUTF16String(new DataView(shared.buffer), 0, 2)).toBe('Hi')
	})

	it('reads an unpaired surrogate as U+FFFD where codec decodeUTF16LE refuses the bytes', () => {
		const bytes = new Uint8Array([0x41, 0x00, 0x00, 0xd8, 0x42, 0x00, 0x00, 0xdc])
		expect(readUTF16String(new DataView(bytes.buffer), 0, 4)).toBe(`A${REPLACEMENT}B${REPLACEMENT}`)
		expect(decodeUTF16LE(bytes)).toBeUndefined()
	})

	it('keeps a paired surrogate and a leading byte order mark', () => {
		const bytes = new Uint8Array([0xff, 0xfe, 0x3d, 0xd8, 0x00, 0xde])
		expect(readUTF16String(new DataView(bytes.buffer), 0, 3)).toBe(
			`${String.fromCodePoint(0xfeff)}${String.fromCodePoint(0x1f600)}`,
		)
	})

	it('reads an empty string for a zero count', () => {
		expect(readUTF16String(new DataView(new ArrayBuffer(2)), 2, 0)).toBe('')
	})

	it('throws MSGError MALFORMED when the requested range exceeds the view bounds', () => {
		const bytes = new Uint8Array([0x41, 0x00])
		const view = new DataView(bytes.buffer)
		const thrown = captureError(() => readUTF16String(view, 0, 1000))
		expect(isMSGError(thrown)).toBe(true)
		expect(isMSGError(thrown) && thrown.code).toBe('MALFORMED')
	})

	it.each([1.5, -1, Number.NaN, Number.POSITIVE_INFINITY])(
		'throws MSGError MALFORMED for the count %s',
		(count) => {
			const view = new DataView(new ArrayBuffer(8))
			const thrown = captureError(() => readUTF16String(view, 0, count))
			expect(isMSGError(thrown) && thrown.code).toBe('MALFORMED')
			expect(isMSGError(thrown) && thrown.context?.charCount).toBe(count)
		},
	)

	it('throws MSGError MALFORMED for a negative offset', () => {
		const thrown = captureError(() => readUTF16String(new DataView(new ArrayBuffer(8)), -2, 1))
		expect(isMSGError(thrown) && thrown.code).toBe('MALFORMED')
	})

	it('throws MSGError RANGE for a count spanning HOST_MAX_UTF16_BYTES and MALFORMED one unit under it', () => {
		const view = new DataView(new ArrayBuffer(8))
		const at = captureError(() => readUTF16String(view, 0, HOST_MAX_UTF16_BYTES / 2))
		const under = captureError(() => readUTF16String(view, 0, HOST_MAX_UTF16_BYTES / 2 - 1))
		expect(isMSGError(at) && at.code).toBe('RANGE')
		expect(isMSGError(at) && at.context).toEqual({
			byteLength: HOST_MAX_UTF16_BYTES,
			limit: HOST_MAX_UTF16_BYTES,
		})
		expect(isMSGError(under) && under.code).toBe('MALFORMED')
	})
})

describe('decodeText', () => {
	it('decodes utf-16le, stripping a leading byte order mark', () => {
		expect(decodeText(new Uint8Array([0xff, 0xfe, 0x48, 0x00, 0x69, 0x00]), 'utf-16le')).toBe('Hi')
	})

	it('decodes utf-8 and reads an ill-formed sequence as U+FFFD', () => {
		expect(decodeText(new TextEncoder().encode('café'), 'utf-8')).toBe('café')
		expect(decodeText(new Uint8Array([0x41, 0xff]), 'utf-8')).toBe(`A${REPLACEMENT}`)
	})

	it('decodes the latin1, iso-8859-1, and us-ascii labels as windows-1252', () => {
		const bytes = new Uint8Array([0x80, 0x93, 0xe9])
		expect(decodeText(bytes, 'latin1')).toBe('€“é')
		expect(decodeText(bytes, 'ISO-8859-1')).toBe('€“é')
		expect(decodeText(bytes, 'us-ascii')).toBe('€“é')
		expect(decodeText(bytes, 'windows-1252')).toBe('€“é')
	})

	it('decodes a label carrying surrounding whitespace and capitals', () => {
		expect(decodeText(new Uint8Array([0xf0, 0xd2]), ' KOI8-R ')).toBe('Пр')
	})

	it('returns undefined for a label the host refuses', () => {
		expect(decodeText(new Uint8Array([0x41]), 'x-unknown')).toBeUndefined()
		expect(decodeText(new Uint8Array([0x41]), 'iso-2022-kr')).toBeUndefined()
		expect(decodeText(new Uint8Array([0x41]), '')).toBeUndefined()
	})

	it('decodes a view over a shared buffer and over a resizable buffer', () => {
		const shared = new Uint8Array(new SharedArrayBuffer(2))
		shared.set([0x48, 0x69])
		const resizable = new Uint8Array(new ArrayBuffer(2, { maxByteLength: 4 }))
		resizable.set([0x48, 0x69])
		expect(decodeText(shared, 'utf-8')).toBe('Hi')
		expect(decodeText(resizable, 'utf-8')).toBe('Hi')
	})

	it('decodes only the bytes a subarray covers', () => {
		expect(decodeText(asciiBytes('xHiy').subarray(1, 3), 'windows-1252')).toBe('Hi')
	})

	it('throws MSGError RANGE at HOST_MAX_STRING_LENGTH bytes and decodes one byte under it in windows-1252', () => {
		const bytes = new Uint8Array(HOST_MAX_STRING_LENGTH)
		const thrown = captureError(() => decodeText(bytes, 'windows-1252'))
		expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
		expect(isMSGError(thrown) && thrown.context).toEqual({
			byteLength: HOST_MAX_STRING_LENGTH,
			limit: HOST_MAX_STRING_LENGTH,
		})
		expect(decodeText(bytes.subarray(0, HOST_MAX_STRING_LENGTH - 1), 'windows-1252')?.length).toBe(
			HOST_MAX_STRING_LENGTH - 1,
		)
	})

	it('throws MSGError RANGE at HOST_MAX_UTF16_BYTES bytes under each UTF-16 label and decodes one code unit under it', () => {
		const bytes = new Uint8Array(HOST_MAX_UTF16_BYTES)
		const refused = ['utf-16le', 'UTF-16BE', 'unicode'].map((label) => {
			const thrown = captureError(() => decodeText(bytes, label))
			return isMSGError(thrown) && thrown.code === 'RANGE' && thrown.context?.limit
		})
		expect(refused).toEqual([HOST_MAX_UTF16_BYTES, HOST_MAX_UTF16_BYTES, HOST_MAX_UTF16_BYTES])
		expect(decodeText(bytes.subarray(0, HOST_MAX_UTF16_BYTES - 2), 'utf-16le')?.length).toBe(
			HOST_MAX_UTF16_BYTES / 2 - 1,
		)
		expect(decodeText(bytes, 'utf-8')?.length).toBe(HOST_MAX_UTF16_BYTES)
	})
})

describe('supportsEncoding', () => {
	it.each(['utf-8', 'UTF-8', ' utf8 ', 'windows-1251', 'koi8-r', 'shift_jis', 'utf-16le'])(
		'answers true for %s',
		(label) => {
			expect(supportsEncoding(label)).toBe(true)
		},
	)

	it.each(['x-unknown', 'iso-2022-kr', 'replacement', '', 'utf-7'])(
		'answers false for "%s"',
		(label) => {
			expect(supportsEncoding(label)).toBe(false)
		},
	)
})

describe('inferCharset', () => {
	it('answers utf-8 for strict UTF-8, ASCII, and empty bytes', () => {
		expect(inferCharset(new TextEncoder().encode('Café €'))).toBe('utf-8')
		expect(inferCharset(asciiBytes('plain'))).toBe('utf-8')
		expect(inferCharset(new Uint8Array(0))).toBe('utf-8')
	})

	it('answers windows-1252 for bytes that are not strict UTF-8', () => {
		expect(inferCharset(asciiBytes('Caf\xe9'))).toBe('windows-1252')
		expect(inferCharset(new Uint8Array([0xc0, 0x80]))).toBe('windows-1252')
		expect(inferCharset(new Uint8Array([0xed, 0xa0, 0x80]))).toBe('windows-1252')
	})
})

describe('decodeMIMEBase64', () => {
	it.each(['aGVsbG8=', 'aGVs\r\nbG8=', 'aGVs!bG8=', 'aGVsbG8', 'aGVsbG9='])(
		'decodes %j to the same bytes',
		(text) => {
			expect(Array.from(decodeMIMEBase64(asciiBytes(text)))).toEqual(HELLO)
		},
	)

	it.each(['aGVs\r\nbG8=', 'aGVs!bG8=', 'aGVsbG8', 'aGVsbG9='])(
		'decodes %j where codec decodeBase64 refuses it',
		(text) => {
			expect(decodeBase64(text)).toBeUndefined()
			expect(Array.from(decodeMIMEBase64(asciiBytes(text)))).toEqual(HELLO)
		},
	)

	it('stops at the first padding character', () => {
		expect(Array.from(decodeMIMEBase64(asciiBytes('aGk=aGk=')))).toEqual([104, 105])
		expect(Array.from(decodeMIMEBase64(asciiBytes('aG=k')))).toEqual([104])
	})

	it('drops a lone trailing character that carries less than one byte', () => {
		expect(Array.from(decodeMIMEBase64(asciiBytes('aGVsbG8xA')))).toEqual([...HELLO, 0x31])
	})

	it('ignores bytes outside ASCII that a windows-1252 reading could mistake', () => {
		expect(
			Array.from(decodeMIMEBase64(new Uint8Array([0xff, 0x80, ...asciiBytes('aGk=')]))),
		).toEqual([104, 105])
	})

	it('returns empty bytes for empty input and never throws on malformed input', () => {
		expect(decodeMIMEBase64(new Uint8Array(0))).toEqual(new Uint8Array(0))
		expect(decodeMIMEBase64(asciiBytes('!!!!'))).toEqual(new Uint8Array(0))
		expect(decodeMIMEBase64(asciiBytes('A'))).toEqual(new Uint8Array(0))
		expect(decodeMIMEBase64(asciiBytes('===='))).toEqual(new Uint8Array(0))
	})

	it('reads back every byte btoa wrote at 76-character lines', () => {
		const every = Uint8Array.from({ length: 256 }, (_, index) => index)
		const encoded = btoa(String.fromCharCode(...every))
			.match(/.{1,76}/g)
			?.join('\r\n')
		expect(decodeMIMEBase64(asciiBytes(requireValue(encoded)))).toEqual(every)
	})

	it('reads each alphabet character btoa writes as its value and every other byte as 64', () => {
		const values = Array.from({ length: 64 }, (_, value) => value)
		const codes = values.map((value) => btoa(String.fromCharCode(value << 2)).charCodeAt(0))
		expect(codes.map((code) => MIME_BASE64_VALUES.charCodeAt(code))).toEqual(values)
		expect(MIME_BASE64_VALUES.length).toBe(256)
		expect(
			Array.from(MIME_BASE64_VALUES).filter((value) => value.charCodeAt(0) !== 64).length,
		).toBe(64)
	})
})

describe('decodeQuotedPrintable', () => {
	it.each(QUOTED_PRINTABLE_RULES)('decodes %j to %j', (input, expected) => {
		expect(decodeQuotedPrintable(asciiBytes(input))).toEqual(asciiBytes(expected))
	})

	it('decodes a long run of spaces before a line end and before text', () => {
		const run = ' '.repeat(10_000)
		expect(decodeQuotedPrintable(asciiBytes(`a${run}\r\nb${run}c`))).toEqual(
			asciiBytes(`a\r\nb${run}c`),
		)
	})
})

describe('truncateAtNull', () => {
	it('truncates at the first NUL, dropping everything after it', () => {
		expect(truncateAtNull('hello\0world')).toBe('hello')
	})

	it('returns the whole text when it carries no NUL', () => {
		expect(truncateAtNull('hello')).toBe('hello')
	})

	it('returns an empty string when the first character is a NUL', () => {
		expect(truncateAtNull('\0hello')).toBe('')
	})
})

describe('toHexLower', () => {
	it('pads a small value to a fixed length', () => {
		expect(toHexLower(255, 2)).toBe('ff')
		expect(toHexLower(0, 4)).toBe('0000')
	})

	it('truncates to the low bits when the value exceeds the padded width', () => {
		expect(toHexLower(0x1ff, 2)).toBe('ff')
	})
})

describe('readMicrosoftUUID', () => {
	it('stringifies a mixed-endian UUID from a known byte vector', () => {
		const data = new Uint8Array([
			0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
			0x10,
		])
		expect(readMicrosoftUUID(data, 0)).toBe('04030201-0605-0807-090a-0b0c0d0e0f10')
	})

	it('reads starting at a non-zero offset', () => {
		const data = new Uint8Array([
			0xff, 0xff, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d,
			0x0e, 0x0f, 0x10,
		])
		expect(readMicrosoftUUID(data, 2)).toBe('04030201-0605-0807-090a-0b0c0d0e0f10')
	})
})

describe('fileTimeToUTCString', () => {
	it('converts the FILETIME epoch (116444736000000000) to the Unix epoch string', () => {
		expect(fileTimeToUTCString(3577643008, 27111902)).toBe(new Date(0).toUTCString())
	})

	it('converts a modern FILETIME vector computed with BigInt (no float drift)', () => {
		// 2024-03-15T12:34:56.000Z, derived in-test through BigInt so it can never drift
		// from the implementation's own arithmetic.
		const epoch = 116444736000000000n
		const targetMs = Date.UTC(2024, 2, 15, 12, 34, 56, 0)
		const fileTime = BigInt(targetMs) * 10000n + epoch
		const low = Number(fileTime & 0xffffffffn)
		const high = Number(fileTime >> 32n)
		expect(fileTimeToUTCString(low, high)).toBe(new Date(targetMs).toUTCString())
	})
})

describe('roundUpToMultiple', () => {
	it('returns 0 for 0', () => {
		expect(roundUpToMultiple(0, 512)).toBe(0)
	})

	it('returns the value unchanged when already an exact multiple', () => {
		expect(roundUpToMultiple(512, 512)).toBe(512)
		expect(roundUpToMultiple(1024, 512)).toBe(1024)
	})

	it('rounds a multiple+1 up to the next boundary', () => {
		expect(roundUpToMultiple(513, 512)).toBe(1024)
	})

	it('answers the exact multiple for a value past 2^31', () => {
		expect(roundUpToMultiple(2_147_483_137, 512)).toBe(2_147_483_648)
		expect(roundUpToMultiple(2 ** 32 + 1, 512)).toBe(2 ** 32 + 512)
		expect(roundUpToMultiple(2 ** 52 + 1, 512)).toBe(2 ** 52 + 512)
	})
})

describe('computeSectors', () => {
	it('returns 0 for 0 bytes', () => {
		expect(computeSectors(0, 512)).toBe(0)
	})

	it('returns exactly 1 for exactly one sector', () => {
		expect(computeSectors(512, 512)).toBe(1)
	})

	it('returns 2 for one sector + 1 byte', () => {
		expect(computeSectors(513, 512)).toBe(2)
	})

	it('counts the sectors of a byte count past 2^31', () => {
		expect(computeSectors(2_147_483_680, 512)).toBe(4_194_305)
	})
})

// the 24-byte embedded header widens to 32 bytes, and a PidTagMessageCodepage entry adds 16
describe('computePaddedLength', () => {
	it('adds the 8 header bytes to a stream when no codepage is appended', () => {
		expect(computePaddedLength(24, undefined)).toBe(32)
		expect(computePaddedLength(40, undefined)).toBe(48)
	})

	it('adds the 8 header bytes and one 16-byte entry when a codepage is appended', () => {
		expect(computePaddedLength(24, 1252)).toBe(48)
		expect(computePaddedLength(40, 0)).toBe(64)
	})

	it('counts a stream shorter than its 24-byte header as the whole header', () => {
		expect(computePaddedLength(0, undefined)).toBe(32)
		expect(computePaddedLength(10, 1251)).toBe(48)
	})
})

describe('compareCFBName', () => {
	it('orders the shorter name first', () => {
		expect(compareCFBName('a', 'ab')).toBeLessThan(0)
		expect(compareCFBName('ab', 'a')).toBeGreaterThan(0)
	})

	it('orders case-insensitively when lengths match', () => {
		expect(compareCFBName('ABC', 'abc')).toBe(0)
		expect(compareCFBName('abc', 'abd')).toBeLessThan(0)
		expect(compareCFBName('ABD', 'abc')).toBeGreaterThan(0)
	})
})

describe('matchesMSG', () => {
	it.each(['test.msg', 'attachmentFiles.msg', 'msgInMsg.msg', 'unicode1.msg'])(
		'returns true for the real MAPI fixture %s',
		(name) => {
			expect(matchesMSG(readFixture(name))).toBe(true)
		},
	)

	it('returns true for burned .msg outputs and embedded .msg attachments', () => {
		const original = new MSG(readFixture('msgInMsg.msg'))
		const embeddedIndex = (original.fields?.attachments ?? []).findIndex(
			(attachment) => attachment.embedded === true,
		)
		expect(matchesMSG(original.burn())).toBe(true)
		expect(matchesMSG(original.attachment(embeddedIndex).bytes)).toBe(true)
	})

	it('returns false for synthetic non-MAPI OLE2/CFB files (.doc, .xls, .ppt, .msi) and root-only CFB', () => {
		const rootOnly = burnCFB([{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, length: 0 }])
		const wordDoc = burnCFB([
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [1], length: 0 },
			{ name: 'WordDocument', category: MSG_CATEGORY_DOCUMENT, length: 0 },
		])
		const excelXls = burnCFB([
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [1], length: 0 },
			{ name: 'Workbook', category: MSG_CATEGORY_DOCUMENT, length: 0 },
		])
		const ppt = burnCFB([
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [1], length: 0 },
			{ name: 'PowerPoint Document', category: MSG_CATEGORY_DOCUMENT, length: 0 },
		])
		const msi = burnCFB([
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [1], length: 0 },
			{ name: '!_Tables', category: MSG_CATEGORY_DOCUMENT, length: 0 },
		])

		expect(matchesMSG(rootOnly)).toBe(false)
		expect(matchesMSG(wordDoc)).toBe(false)
		expect(matchesMSG(excelXls)).toBe(false)
		expect(matchesMSG(ppt)).toBe(false)
		expect(matchesMSG(msi)).toBe(false)
	})

	it('returns false for bare 8-byte CFB header, truncated CFB, invalid sector shift, and cyclic chains', () => {
		const valid = readFixture('test.msg')
		const bareHeader = Uint8Array.from(MSG_FILE_HEADER)
		const truncated512 = valid.slice(0, 512)
		const badShift = patchBytes(valid, [[30, 7]])
		const propertyStart = new DataView(valid.buffer, valid.byteOffset, valid.byteLength).getInt32(
			MSG_HEADER_PROPERTY_START_OFFSET,
			true,
		)
		const fatOffset = locateFATEntry(valid, propertyStart)
		const cyclicDir = patchBytes(valid, [
			[fatOffset, propertyStart & 0xff],
			[fatOffset + 1, (propertyStart >>> 8) & 0xff],
			[fatOffset + 2, (propertyStart >>> 16) & 0xff],
			[fatOffset + 3, (propertyStart >>> 24) & 0xff],
		])
		const badXbat = patchBytes(valid, [
			[MSG_HEADER_XBAT_COUNT_OFFSET, 1],
			[MSG_HEADER_XBAT_START_OFFSET, propertyStart],
		])

		expect(matchesMSG(bareHeader)).toBe(false)
		expect(matchesMSG(truncated512)).toBe(false)
		expect(matchesMSG(badShift)).toBe(false)
		expect(matchesMSG(cyclicDir)).toBe(false)
		expect(matchesMSG(badXbat)).toBe(false)
	})

	it('returns false for empty, ASCII, detached, and resized out-of-bounds buffers without throwing', () => {
		const detached = readFixture('test.msg')
		structuredClone(detached.buffer, { transfer: [detached.buffer] })

		const resizable = new ArrayBuffer(1024, { maxByteLength: 1024 })
		const resizedView = new Uint8Array(resizable, 512, 512)
		resizable.resize(256)

		expect(matchesMSG(new Uint8Array(0))).toBe(false)
		expect(matchesMSG(asciiBytes('not a compound file at all'))).toBe(false)
		expect(matchesMSG(detached)).toBe(false)
		expect(matchesMSG(resizedView)).toBe(false)
	})

	it('keeps answering after a consumer tries to write the published signature', () => {
		expect(Reflect.set(MSG_FILE_HEADER, 0, 0x00)).toBe(false)
		expect(MSG_FILE_HEADER[0]).toBe(0xd0)

		expect(matchesMSG(readFixture('test.msg'))).toBe(true)
	})
})

describe('matchesEML', () => {
	const related = new Uint8Array(
		readFileSync(join(WORKSPACE_ROOT, 'tests', 'fixtures', 'related.eml')),
	)

	it('returns true for real EML fixtures and matches parseEML agreement across inputs', () => {
		const candidates: ReadonlyArray<string | Uint8Array> = [
			related,
			'From: alice@example.test\r\nSubject: Hi\r\n\r\nBody',
			'MIME-Version: 1.0\r\nContent-Type: text/plain\r\n\r\nBody',
			'From: Alice\nSubject: Hi\n\nBody',
			'GET / HTTP/1.1\r\nHost: example.test\r\nFrom: alice@example.test\r\n\r\n',
			'Content-Type: application/json\r\nDate: Mon, 01 Jan 2024 00:00:00 GMT\r\n\r\n{}',
			'event: message\ndata: {"a":1}\n\n',
			'from: alice@example.test\nto:\n  - bob@example.test',
			'{"from":"alice@example.test","subject":"Hi"}',
			readFixture('test.msg'),
			new Uint8Array(0),
		]

		expect(matchesEML(related)).toBe(true)
		for (const candidate of candidates) {
			expect(matchesEML(candidate)).toBe(parseEML(candidate) !== undefined)
		}
	})

	it('returns false for detached and resized out-of-bounds buffers without throwing', () => {
		const detached = asciiBytes('From: a@example.test\r\nSubject: Hi\r\n\r\nBody')
		structuredClone(detached.buffer, { transfer: [detached.buffer] })

		const resizable = new ArrayBuffer(64, { maxByteLength: 64 })
		const resizedView = new Uint8Array(resizable, 32, 32)
		resizable.resize(8)

		expect(matchesEML(detached)).toBe(false)
		expect(matchesEML(resizedView)).toBe(false)
	})
})

// The 49-byte compressed RTF of MS-OXRTFCP § 3.1.1.1.
const RTF_EXAMPLE: readonly number[] = [
	0x2d, 0x00, 0x00, 0x00, 0x2b, 0x00, 0x00, 0x00, 0x4c, 0x5a, 0x46, 0x75, 0xf1, 0xc5, 0xc7, 0xa7,
	0x03, 0x00, 0x0a, 0x00, 0x72, 0x63, 0x70, 0x67, 0x31, 0x32, 0x35, 0x42, 0x32, 0x0a, 0xf3, 0x20,
	0x68, 0x65, 0x6c, 0x09, 0x00, 0x20, 0x62, 0x77, 0x05, 0xb0, 0x6c, 0x64, 0x7d, 0x0a, 0x80, 0x0f,
	0xa0,
]

// Each row reads [defect, edit to the worked example's header or content].
const RTF_REFUSALS: ReadonlyArray<readonly [string, (view: DataView) => void]> = [
	['a flipped content byte', (view) => view.setUint8(20, view.getUint8(20) ^ 0x01)],
	['a flipped CRC byte', (view) => view.setUint8(12, view.getUint8(12) ^ 0x01)],
	['an unknown COMPTYPE', (view) => view.setUint32(8, 0x12345678, true)],
	['a COMPSIZE beyond the input', (view) => view.setUint32(0, 46, true)],
	['a COMPSIZE under the header', (view) => view.setUint32(0, 11, true)],
	['a RAWSIZE over the expansion bound', (view) => view.setUint32(4, 0xffffffff, true)],
	[
		'a MELA RAWSIZE over the content',
		(view) => {
			view.setUint32(8, RTF_UNCOMPRESSED_MAGIC, true)
			view.setUint32(4, 0xffffffff, true)
		},
	],
	['a RAWSIZE a literal overruns', (view) => view.setUint32(4, 42, true)],
	['a RAWSIZE a reference overruns', (view) => view.setUint32(4, 20, true)],
	['a RAWSIZE past the output', (view) => view.setUint32(4, 44, true)],
]

// Each row reads [Windows charset, codepage].
const RTF_CHARSETS: ReadonlyArray<readonly [number, number]> = [
	[0, 1252],
	[77, 10000],
	[128, 932],
	[129, 949],
	[134, 936],
	[136, 950],
	[161, 1253],
	[162, 1254],
	[163, 1258],
	[177, 1255],
	[178, 1256],
	[186, 1257],
	[204, 1251],
	[222, 874],
	[238, 1250],
]

// An HTML document encapsulated in the shape of the MS-OXRTFEX § 3.1 example.
const RTF_HTML_DOCUMENT = [
	'{\\rtf1\\ansi\\ansicpg1251\\fromhtml1 \\deff0{\\fonttbl',
	'{\\f0\\fswiss\\fcharset204 Arial;}',
	'{\\f1\\fmodern Courier New;}',
	'{\\f2\\fswiss\\fcharset0 Arial;}}',
	'{\\colortbl\\red0\\green0\\blue0;}',
	'{\\*\\generator Msftedit 5.41;}',
	'{\\*\\htmltag19 <html>}',
	'{\\*\\htmltag34 <head>}',
	'{\\*\\htmltag1 \\par <style>\\par p \\{ margin: 0 \\}\\par q:before \\{ content: "\\\\201C" \\}\\par </style>}',
	'{\\*\\htmltag41 </head>}',
	'{\\*\\htmltag50 <body>}\\htmlrtf \\f0\\fs20\\htmlrtf0',
	"{\\*\\htmltag64 <p>}\\htmlrtf {\\htmlrtf0 \\'cf\\'f0\\'e8\\'e2\\'e5\\'f2{\\*\\htmltag84 &nbsp;}" +
		"\\htmlrtf\\'a0\\htmlrtf0 {\\*\\htmltag148 <b>}\\htmlrtf {\\b\\htmlrtf0 bold\\htmlrtf }\\htmlrtf0 " +
		"{\\*\\htmltag156 </b>} {\\f2 caf\\'e9} {\\*\\htmltag84 &lt;}\\htmlrtf <\\htmlrtf0 " +
		'\\uc1\\u8364 ?\\u-21504 ?\\htmlrtf\\par}\\htmlrtf0',
	'{\\*\\htmltag72 </p>}',
	'{\\*\\htmltag58 </body>}',
	'{\\*\\htmltag27 </html>}}',
].join('\r\n')

const RTF_HTML_ORIGINAL =
	'<html><head>\r\n<style>\r\np { margin: 0 }\r\nq:before { content: "\\201C" }\r\n</style></head>' +
	'<body><p>Привет&nbsp;<b>bold</b> café &lt;€가</p></body></html>'

// Each row reads [defect, RTF as one byte per character].
const RTF_MALFORMED: ReadonlyArray<readonly [string, string]> = [
	['an empty input', ''],
	['the opening alone', '{\\rtf1'],
	['text outside any group', '\\rtf1\\fromhtml1 x'],
	['an unclosed document', '{\\rtf1\\fromhtml1 {\\*\\htmltag <p>}'],
	['a closing brace before any group', '}{\\rtf1\\fromhtml1 }'],
	['a hex escape cut short by a brace', "{\\rtf1\\fromhtml1 \\'4}"],
	['a hex escape with no hex digit', "{\\rtf1\\fromhtml1 \\'zz}"],
	['a trailing backslash', '{\\rtf1\\fromhtml1 \\'],
	['a trailing control word', '{\\rtf1\\fromhtml1 \\par'],
	['a trailing parameter', '{\\rtf1\\fromhtml1 \\u-'],
	['control and high bytes', '{\\rtf1\\fromhtml1 \x00\xff\x80\\\x00{\\\xff}'],
]

describe('resolveCodepage', () => {
	it('resolves every mapped codepage whose label the host decodes to that label', () => {
		const entries = Object.entries(MSG_CODEPAGES).filter(([, label]) => supportsEncoding(label))
		expect(entries.length).toBe(Object.keys(MSG_CODEPAGES).length - 1)
		expect(
			entries.filter(([codepage, label]) => resolveCodepage(Number(codepage)) !== label),
		).toEqual([])
		expect(resolveCodepage(1251)).toBe('windows-1251')
		expect(resolveCodepage(65001)).toBe('utf-8')
	})

	it('falls back to windows-1252 for an absent or unmapped codepage', () => {
		expect(resolveCodepage(undefined)).toBe('windows-1252')
		expect(resolveCodepage(0)).toBe('windows-1252')
		expect(resolveCodepage(28602)).toBe('windows-1252')
		expect(resolveCodepage(-1)).toBe('windows-1252')
	})

	it('falls back to windows-1252 for a mapped label the host decoder refuses', () => {
		expect(MSG_CODEPAGES[50225]).toBe('iso-2022-kr')
		expect(supportsEncoding('iso-2022-kr')).toBe(false)
		expect(resolveCodepage(50225)).toBe('windows-1252')
	})

	it('publishes a frozen codepage table', () => {
		expect(Object.isFrozen(MSG_CODEPAGES)).toBe(true)
		expect(Reflect.set(MSG_CODEPAGES, 1251, 'utf-8')).toBe(false)
	})
})

describe('resolveCharset', () => {
	it('maps each Windows charset to its codepage', () => {
		expect(RTF_CHARSETS.map(([charset]) => [charset, resolveCharset(charset, 437)])).toEqual(
			RTF_CHARSETS,
		)
	})

	it('answers the default codepage for the default charset and an unknown one', () => {
		expect(resolveCharset(1, 932)).toBe(932)
		expect(resolveCharset(2, 1251)).toBe(1251)
		expect(resolveCharset(255, 1250)).toBe(1250)
	})
})

describe('decompressRTF', () => {
	it('reproduces the MS-OXRTFCP worked example byte for byte', () => {
		const output = decompressRTF(Uint8Array.from(RTF_EXAMPLE))
		expect(output && Array.from(output)).toEqual(
			Array.from(asciiBytes('{\\rtf1\\ansi\\ansicpg1252\\pard hello world}\r\n')),
		)
	})

	it('reads the example through a view at a non-zero byte offset', () => {
		const backing = new Uint8Array(RTF_EXAMPLE.length + 3)
		backing.set(RTF_EXAMPLE, 3)
		expect(decompressRTF(backing.subarray(3))?.length).toBe(43)
	})

	it.each(['test', 'unicode1', 'msgInMsg', 'attachmentFiles'])(
		'decompresses %s.msg to RAWSIZE bytes opening {\\rtf1',
		(name) => {
			const compressed = requireValue(new MSG(readFixture(`${name}.msg`)).fields?.compressedRTF)
			const raw = new DataView(compressed.buffer, compressed.byteOffset).getUint32(4, true)
			const output = requireValue(decompressRTF(compressed))
			expect(output.length).toBe(raw)
			expect(Array.from(output.subarray(0, 6))).toEqual(Array.from(asciiBytes('{\\rtf1')))
		},
	)

	it('copies a reference that overlaps the bytes it writes', () => {
		// Literal `a` at ring position 207, then offset 207 length 5, then the end reference at 213.
		expect(
			Array.from(
				decompressRTF(
					frameCompressedRTF(Uint8Array.from([0x06, 0x61, 0x0c, 0xf3, 0x0d, 0x50]), 6),
				) ?? [],
			),
		).toEqual(Array.from(asciiBytes('aaaaaa')))
	})

	it('reads zeros from a ring slot past the dictionary that no output has reached', () => {
		const body = frameCompressedRTF(Uint8Array.from([0x03, 0x12, 0xc0, 0x0d, 0x10]), 2)
		expect(Array.from(decompressRTF(body) ?? [])).toEqual([0, 0])
	})

	it('decompresses the literal-token bodies buildCompressedRTF writes', () => {
		const rtf = asciiBytes('{\\rtf1 literal tokens across more than one control byte}')
		expect(Array.from(decompressRTF(buildCompressedRTF(rtf)) ?? [])).toEqual(Array.from(rtf))
	})

	it('passes MELA content through as a copy of its first RAWSIZE bytes', () => {
		const body = buildCompressedRTF(asciiBytes('{\\rtf1 plain}'), RTF_UNCOMPRESSED_MAGIC)
		const output = requireValue(decompressRTF(body))
		body.fill(0, 16)
		expect(Array.from(output)).toEqual(Array.from(asciiBytes('{\\rtf1 plain}')))

		const shorter = buildCompressedRTF(asciiBytes('{}xyz'), RTF_UNCOMPRESSED_MAGIC)
		new DataView(shorter.buffer).setUint32(4, 2, true)
		expect(Array.from(decompressRTF(shorter) ?? [])).toEqual(Array.from(asciiBytes('{}')))
	})

	it.each(RTF_REFUSALS)('returns undefined for %s', (_, edit) => {
		const body = Uint8Array.from(RTF_EXAMPLE)
		edit(new DataView(body.buffer))
		expect(captureError(() => decompressRTF(body))).toBeUndefined()
		expect(decompressRTF(body)).toBeUndefined()
	})

	it.each([0, 1, 15, 16, 30, 47])(
		'returns undefined for the example truncated to %i bytes',
		(length) => {
			expect(decompressRTF(Uint8Array.from(RTF_EXAMPLE).subarray(0, length))).toBeUndefined()
		},
	)

	it('returns undefined for content that ends before the end reference', () => {
		expect(decompressRTF(frameCompressedRTF(Uint8Array.from([0x00, 0x61]), 1))).toBeUndefined()
	})

	it('returns undefined for a MELA RAWSIZE beyond its content', () => {
		const body = buildCompressedRTF(asciiBytes('{}'), RTF_UNCOMPRESSED_MAGIC)
		new DataView(body.buffer).setUint32(4, 3, true)
		expect(decompressRTF(body)).toBeUndefined()
	})

	it('returns undefined for a MELA COMPSIZE beyond the input', () => {
		const body = buildCompressedRTF(asciiBytes('{}'), RTF_UNCOMPRESSED_MAGIC)
		const view = new DataView(body.buffer)
		view.setUint32(0, 22, true)
		view.setUint32(4, 5, true)
		expect(decompressRTF(body)).toBeUndefined()
	})

	it('allocates no output for a RAWSIZE over the expansion bound', () => {
		const body = Uint8Array.from(RTF_EXAMPLE)
		new DataView(body.buffer).setUint32(4, 0xffffffff, true)
		const before = process.memoryUsage().arrayBuffers
		const output = decompressRTF(body)
		// A preallocated output at this RAWSIZE adds 4 GiB of array buffers until collected.
		expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(0x100000)
		expect(output).toBeUndefined()
	})

	it('passes MELA content of RTF_MAX_BYTES through', () => {
		const body = frameCompressedRTF(
			new Uint8Array(RTF_MAX_BYTES),
			RTF_MAX_BYTES,
			RTF_UNCOMPRESSED_MAGIC,
		)
		expect(decompressRTF(body)?.length).toBe(RTF_MAX_BYTES)
	})

	it('returns undefined for a MELA RAWSIZE one byte past RTF_MAX_BYTES', () => {
		const body = frameCompressedRTF(
			new Uint8Array(RTF_MAX_BYTES + 1),
			RTF_MAX_BYTES + 1,
			RTF_UNCOMPRESSED_MAGIC,
		)
		expect(decompressRTF(body)?.length).toBeUndefined()
	})

	it('allocates no output for an LZFu RAWSIZE past RTF_MAX_BYTES within the expansion bound', () => {
		const body = frameCompressedRTF(
			new Uint8Array(Math.ceil((RTF_MAX_BYTES + 1) / 8)),
			RTF_MAX_BYTES + 1,
			RTF_UNCOMPRESSED_MAGIC,
		)
		// All-zero content has CRC 0, the CRC a MELA frame writes, so this frame skips `computeRTFCRC`.
		new DataView(body.buffer).setUint32(8, RTF_COMPRESSED_MAGIC, true)
		const before = process.memoryUsage().arrayBuffers
		const output = decompressRTF(body)
		// A preallocated output at this RAWSIZE adds 64 MiB of array buffers until collected.
		expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(0x100000)
		expect(output).toBeUndefined()
	})

	it('publishes the dictionary, the CRC table, and the COMPTYPE magic numbers', () => {
		expect(RTF_DICTIONARY.length).toBe(207)
		expect(RTF_DICTIONARY.startsWith('{\\rtf1\\ansi\\mac\\deff0\\deftab720')).toBe(true)
		expect(RTF_CRC_TABLE.length).toBe(256)
		expect(RTF_CRC_TABLE[1]).toBe(0x77073096)
		expect(RTF_CRC_TABLE[255]).toBe(0x2d02ef8d)
		expect(Object.isFrozen(RTF_CRC_TABLE)).toBe(true)
		expect(RTF_COMPRESSED_MAGIC).toBe(new DataView(asciiBytes('LZFu').buffer).getUint32(0, true))
		expect(RTF_UNCOMPRESSED_MAGIC).toBe(new DataView(asciiBytes('MELA').buffer).getUint32(0, true))
	})
})

describe('extractRTFHTML', () => {
	it('recovers the HTML a document in the shape of the MS-OXRTFEX example encapsulates', () => {
		expect(extractRTFHTML(asciiBytes(RTF_HTML_DOCUMENT))).toBe(RTF_HTML_ORIGINAL)
	})

	it.each(['test', 'unicode1', 'msgInMsg', 'attachmentFiles'])(
		'extracts HTML opening with a tag from %s.msg',
		(name) => {
			const compressed = requireValue(new MSG(readFixture(`${name}.msg`)).fields?.compressedRTF)
			const html = requireValue(extractRTFHTML(requireValue(decompressRTF(compressed))))
			expect(html).toMatch(/^\s*<[!a-z]/iu)
			expect(html).toMatch(/<\/html>\s*$/iu)
		},
	)

	it('decodes the Shift-JIS text of unicode1.msg through its fcharset128 font', () => {
		const compressed = requireValue(new MSG(readFixture('unicode1.msg')).fields?.compressedRTF)
		const html = requireValue(extractRTFHTML(requireValue(decompressRTF(compressed))))
		expect(html).toMatch(/[぀-ヿ一-鿿]/u)
		expect(html).not.toContain(REPLACEMENT)
	})

	it('returns undefined for RTF made from plain text', () => {
		expect(
			extractRTFHTML(
				asciiBytes('{\\rtf1\\ansi\\ansicpg1252\\fromtext \\deff0{\\fonttbl{\\f0 Arial;}}hi}'),
			),
		).toBeUndefined()
		expect(
			extractRTFHTML(asciiBytes('{\\rtf1\\fromtext\\fromhtml1 {\\*\\htmltag <p>}}')),
		).toBeUndefined()
	})

	it('returns undefined for RTF that names neither fromhtml1 nor fromtext', () => {
		expect(
			extractRTFHTML(asciiBytes('{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0 Arial;}}hi}')),
		).toBeUndefined()
		expect(
			extractRTFHTML(asciiBytes('{\\rtf1\\ansi\\fromhtml0 {\\*\\htmltag <p>}}')),
		).toBeUndefined()
	})

	it('reads fromhtml1 as the tenth token after rtf1 and not as the eleventh', () => {
		expect(
			extractRTFHTML(asciiBytes(`{\\rtf1${'\\ansi'.repeat(9)}\\fromhtml1 {\\*\\htmltag <p>}}`)),
		).toBe('<p>')
		expect(
			extractRTFHTML(asciiBytes(`{\\rtf1${'\\ansi'.repeat(10)}\\fromhtml1 {\\*\\htmltag <p>}}`)),
		).toBeUndefined()
		expect(
			extractRTFHTML(asciiBytes(`{\\rtf1${'{}'.repeat(10)}\\fromhtml1 {\\*\\htmltag <p>}}`)),
		).toBeUndefined()
	})

	it('accepts nesting at RTF_MAX_DEPTH and refuses nesting past it', () => {
		const header = '{\\rtf1\\fromhtml1 '
		expect(
			extractRTFHTML(
				asciiBytes(`${header}${'{'.repeat(RTF_MAX_DEPTH - 1)}x${'}'.repeat(RTF_MAX_DEPTH)}`),
			),
		).toBe('x')
		expect(
			extractRTFHTML(
				asciiBytes(`${header}${'{'.repeat(RTF_MAX_DEPTH)}x${'}'.repeat(RTF_MAX_DEPTH + 1)}`),
			),
		).toBeUndefined()
	})

	it('returns the HTML of a document padded with line feeds to RTF_MAX_BYTES', () => {
		const head = '{\\rtf1\\fromhtml1 {\\*\\htmltag <p>}'
		const rtf = requireValue(encodeUTF8(`${head}${'\n'.repeat(RTF_MAX_BYTES - head.length - 1)}}`))
		expect(rtf.length).toBe(RTF_MAX_BYTES)
		expect(extractRTFHTML(rtf)).toBe('<p>')
	})

	it('returns undefined for the same document one byte past RTF_MAX_BYTES', () => {
		const head = '{\\rtf1\\fromhtml1 {\\*\\htmltag <p>}'
		const rtf = requireValue(encodeUTF8(`${head}${'\n'.repeat(RTF_MAX_BYTES - head.length)}}`))
		expect(rtf.length).toBe(RTF_MAX_BYTES + 1)
		expect(extractRTFHTML(rtf)).toBeUndefined()
	})

	it('reads each fcharset font table entry and only the first font table', () => {
		const rtf =
			'{\\rtf1\\ansi\\ansicpg1252\\fromhtml1 {\\fonttbl{\\f0\\fcharset204 A;}{\\f1 B;}}' +
			"{\\fonttbl{\\f1\\fcharset204 C;}}\\f0\\'cf\\f1\\'cf}"
		expect(extractRTFHTML(asciiBytes(rtf))).toBe('ПÏ')
	})

	it('decodes htmltag bytes in the ansicpg codepage and text in the current font, restored per group', () => {
		const rtf =
			'{\\rtf1\\ansi\\ansicpg1251\\fromhtml1 \\deff0{\\fonttbl{\\f0\\fcharset204 A;}{\\f1\\fcharset0 B;}}' +
			"\\f1{\\*\\htmltag \\'e9}\\'e9{\\f0\\'e9}\\'e9\\f0{\\f1 x}\\'e9}"
		expect(extractRTFHTML(asciiBytes(rtf))).toBe('йéйéxй')
	})

	it('emits tab, line, and par inside and outside an htmltag group', () => {
		const rtf =
			'{\\rtf1\\fromhtml1 {\\*\\htmltag a\\tab b\\line c\\par d}e\\tab f\\line g\\par\nh\\\nend}'
		expect(extractRTFHTML(asciiBytes(rtf))).toBe('a\tb\r\nc\r\nde\tf\r\ng\r\nh\r\nend')
	})

	it('skips the ucN fallback characters, a control word or a hex byte counting as one', () => {
		const rtf = "{\\rtf1\\fromhtml1 \\uc2\\u8364 ab\\u8364\\'80\\b x{\\uc0\\u8364}y\\u8364 ?zw}"
		expect(extractRTFHTML(asciiBytes(rtf))).toBe('€€x€y€w')
		expect(extractRTFHTML(asciiBytes('{\\rtf1\\fromhtml1 \\u8364\\par x}'))).toBe('€x')
		expect(extractRTFHTML(asciiBytes('{\\rtf1\\fromhtml1 \\u8364\\~x}'))).toBe('€x')
	})

	it('ends the fallback characters at a brace and reads a negative ucN as 0', () => {
		expect(extractRTFHTML(asciiBytes('{\\rtf1\\fromhtml1 {\\u8364}x\\u8364{y}}'))).toBe('€x€y')
		expect(extractRTFHTML(asciiBytes('{\\rtf1\\fromhtml1 \\uc-1\\u8364\\par ?x}'))).toBe('€\r\n?x')
	})

	it('scopes htmlrtf suppression to its group', () => {
		const rtf = '{\\rtf1\\fromhtml1 a{\\htmlrtf b}c\\htmlrtf1 d{\\htmlrtf0 e}f\\htmlrtf0 g}'
		expect(extractRTFHTML(asciiBytes(rtf))).toBe('aceg')
	})

	it('restores at each closing brace the state of the group it closes, two levels deep', () => {
		const rtf = '{\\rtf1\\fromhtml1 a{\\htmlrtf1 {\\htmlrtf0 b}c{}d}e{\\uc2 {\\uc0 }\\u8364 xyf}g}'
		expect(extractRTFHTML(asciiBytes(rtf))).toBe('abe€fg')
	})

	it('skips the header destinations and every unknown ignorable destination', () => {
		const rtf =
			'{\\rtf1\\fromhtml1 {\\colortbl x;}{\\stylesheet x}{\\info x}{\\pict x}{\\*\\generator x}' +
			'{\\*\\mhtmltag x}{\\*\\generator {\\*\\htmltag x}}{\\*\\htmltag y}z}'
		expect(extractRTFHTML(asciiBytes(rtf))).toBe('yz')
	})

	it('never throws and returns undefined for every truncation of a well-formed document', () => {
		const bytes = asciiBytes(RTF_HTML_DOCUMENT)
		const readings = Array.from(
			{ length: bytes.length },
			(_, length) =>
				captureError(() => extractRTFHTML(bytes.subarray(0, length))) ??
				extractRTFHTML(bytes.subarray(0, length)),
		)
		expect(readings.filter((reading) => reading !== undefined)).toEqual([])
	})

	it.each(RTF_MALFORMED)('returns undefined without throwing for %s', (_, rtf) => {
		expect(captureError(() => extractRTFHTML(asciiBytes(rtf)))).toBeUndefined()
		expect(extractRTFHTML(asciiBytes(rtf))).toBeUndefined()
	})
})

describe('detectFormat', () => {
	it('detects eml from a .eml filename', () => {
		expect(detectFormat('message.eml', undefined)).toBe('eml')
		expect(detectFormat('MESSAGE.EML', undefined)).toBe('eml')
	})

	it('detects msg from a .msg filename', () => {
		expect(detectFormat('message.msg', undefined)).toBe('msg')
	})

	it('detects eml from a message/rfc822 mime type', () => {
		expect(detectFormat(undefined, 'message/rfc822')).toBe('eml')
	})

	it('detects msg from an application/vnd.ms-outlook mime type', () => {
		expect(detectFormat(undefined, 'application/vnd.ms-outlook')).toBe('msg')
	})

	it('prefers the filename extension over the mime type', () => {
		expect(detectFormat('message.eml', 'application/vnd.ms-outlook')).toBe('eml')
	})

	it('returns undefined when neither hint resolves', () => {
		expect(detectFormat(undefined, undefined)).toBeUndefined()
		expect(detectFormat('message.txt', 'text/plain')).toBeUndefined()
	})
})

describe('inferExtension', () => {
	it('infers from a known mime type', () => {
		expect(inferExtension('image/jpeg')).toBe('.jpg')
	})

	it('infers from a filename extension', () => {
		expect(inferExtension(undefined, 'archive.zip')).toBe('.zip')
	})

	it('prefers the filename over the mime type', () => {
		expect(inferExtension('image/png', 'photo.jpeg')).toBe('.jpeg')
	})

	it('falls back to .bin when neither hint resolves', () => {
		expect(inferExtension()).toBe('.bin')
		expect(inferExtension('application/x-custom')).toBe('.bin')
		expect(inferExtension(undefined, 'no-extension-here')).toBe('.bin')
	})

	it('answers .bin for a mime type of 134217729 semicolons without splitting it', () => {
		expect(inferExtension(';'.repeat(134_217_729))).toBe('.bin')
	})
})

describe('extractMIMEHeaders', () => {
	it('reads each header under its lowercase name', () => {
		const headers = extractMIMEHeaders('Subject: Hello\r\nFROM: alice@example.com\r\n')
		expect(headers.get('subject')?.value).toBe('Hello')
		expect(headers.get('from')?.value).toBe('alice@example.com')
	})

	it('unfolds a space-indented continuation by removing the line break alone', () => {
		const headers = extractMIMEHeaders('Subject: Hello\r\n World\r\n')
		expect(headers.get('subject')?.value).toBe('Hello World')
	})

	it('keeps the tab that opens a continuation line', () => {
		const headers = extractMIMEHeaders('Subject: Hello\r\n\tWorld\r\n')
		expect(headers.get('subject')?.value).toBe('Hello\tWorld')
	})

	it('unfolds a bare LF continuation across several lines', () => {
		const headers = extractMIMEHeaders('Subject: one\n two\n  three\nX: y')
		expect(headers.get('subject')?.value).toBe('one two  three')
		expect(headers.get('x')?.value).toBe('y')
	})

	it('reads content-type parameters', () => {
		const headers = extractMIMEHeaders('Content-Type: text/plain; charset="utf-8"\r\n')
		const header = requireValue(headers.get('content-type'))
		expect(header.value).toBe('text/plain')
		expect(header.params.get('charset')).toBe('utf-8')
	})

	it('reads a folded content-disposition parameter list', () => {
		const headers = extractMIMEHeaders(
			'Content-Disposition: attachment;\r\n\tfilename="a;b.pdf"\r\n',
		)
		const header = requireValue(headers.get('content-disposition'))
		expect(header.value).toBe('attachment')
		expect(header.params.get('filename')).toBe('a;b.pdf')
	})

	it('keeps the whole value of a header that takes no parameters', () => {
		const headers = extractMIMEHeaders('Subject: Minutes; draft two\r\nTo: a@x.test; b=c\r\n')
		expect(headers.get('subject')).toStrictEqual({ value: 'Minutes; draft two', params: new Map() })
		expect(headers.get('to')).toStrictEqual({ value: 'a@x.test; b=c', params: new Map() })
	})

	it('keeps only the first occurrence of a repeated header', () => {
		const headers = extractMIMEHeaders('X-Test: first\r\nX-Test: second\r\n')
		expect(headers.get('x-test')?.value).toBe('first')
	})

	it('keeps the order of first occurrences', () => {
		const headers = extractMIMEHeaders('B: 1\r\nA: 2\r\nB: 3\r\nC: 4')
		expect(Array.from(headers.keys())).toEqual(['b', 'a', 'c'])
	})

	it('skips a line with no colon and a continuation with no field before it', () => {
		const headers = extractMIMEHeaders(' Leading: x\r\nNo colon here\r\nSubject: s')
		expect(Array.from(headers.keys())).toEqual(['subject'])
	})

	it('trims the name and the value', () => {
		const headers = extractMIMEHeaders('Subject :  padded  \r\n')
		expect(headers.get('subject')?.value).toBe('padded')
	})

	it('returns an empty map for empty text', () => {
		expect(extractMIMEHeaders('').size).toBe(0)
	})

	it(
		'reads text of MIME_MAX_HEADER_BYTES code units and throws MSGError RANGE for one more',
		{ timeout: BOUND_BUDGET },
		() => {
			const at = extractMIMEHeaders(`s: ${'a'.repeat(MIME_MAX_HEADER_BYTES - 3)}`)
			const past = captureError(() =>
				extractMIMEHeaders(`s: ${'a'.repeat(MIME_MAX_HEADER_BYTES - 2)}`),
			)

			expect(at.get('s')?.value.length).toBe(MIME_MAX_HEADER_BYTES - 3)
			expect(isMSGError(past) && past.code).toBe('RANGE')
			expect(isMSGError(past) && past.context).toEqual({
				length: MIME_MAX_HEADER_BYTES + 1,
				max: MIME_MAX_HEADER_BYTES,
			})
		},
	)
})

describe('extractMIMEHeader', () => {
	it(
		'reads text of MIME_MAX_HEADER_BYTES code units and throws MSGError RANGE for one more',
		{ timeout: BOUND_BUDGET },
		() => {
			const at = extractMIMEHeader('a'.repeat(MIME_MAX_HEADER_BYTES))
			const past = captureError(() => extractMIMEHeader('a'.repeat(MIME_MAX_HEADER_BYTES + 1)))

			expect(at.value.length).toBe(MIME_MAX_HEADER_BYTES)
			expect(isMSGError(past) && past.code).toBe('RANGE')
			expect(isMSGError(past) && past.context).toEqual({
				length: MIME_MAX_HEADER_BYTES + 1,
				max: MIME_MAX_HEADER_BYTES,
			})
		},
	)

	it.each(PARAMETER_RULES)('extracts the filename parameter as it %s', (_title, text, expected) => {
		expect(extractMIMEHeader(text).params.get('filename')).toBe(expected)
	})

	it('reads the value before the first top-level semicolon, without its comments', () => {
		expect(extractMIMEHeader('text/plain (body text); charset=utf-8').value).toBe('text/plain')
	})

	it('keeps encoded-word-shaped boundary and charset values literal (RFC 2047 § 5)', () => {
		const header = extractMIMEHeader(
			'multipart/mixed; boundary="=?utf-8?q?mix?="; charset==?utf-8?q?x?=; ' +
				'start*0="=?utf-8?q?"; start*1="a?="',
		)
		expect(header.params.get('boundary')).toBe('=?utf-8?q?mix?=')
		expect(header.params.get('charset')).toBe('=?utf-8?q?x?=')
		expect(header.params.get('start')).toBe('=?utf-8?q?a?=')
	})

	it.each([
		['name', 'image/png; name="=?UTF-8?Q?caf=C3=A9.png?="'],
		['filename', 'attachment; filename*0="=?UTF-8?Q?caf"; filename*1="=C3=A9.png?="'],
	])('decodes the encoded words of a plain %s parameter', (name, text) => {
		expect(extractMIMEHeader(text).params.get(name)).toBe('café.png')
	})

	it('removes a comment from a parameter value, as RFC 2045 § 5.1 reads it', () => {
		const header = extractMIMEHeader('text/plain; charset=us-ascii (Plain text)')
		expect(header.params.get('charset')).toBe('us-ascii')
	})

	it('lowercases a parameter name and skips a segment with no name or no equals sign', () => {
		const header = extractMIMEHeader('text/plain; junk; =x; CHARSET=utf-8')
		expect(Array.from(header.params)).toEqual([['charset', 'utf-8']])
	})

	it('keeps a section name whose index has a leading zero as a parameter of its own', () => {
		const header = extractMIMEHeader('attachment; filename*01=x')
		expect(Array.from(header.params)).toEqual([['filename*01', 'x']])
	})

	it('reads the rest of the value as one quoted string when a quote never closes', () => {
		const header = extractMIMEHeader('attachment; filename="a;b.pdf; size=3')
		expect(header.value).toBe('attachment')
		expect(Array.from(header.params)).toEqual([['filename', '"a;b.pdf; size=3']])
	})

	it('returns an empty value and no parameters for empty text', () => {
		expect(extractMIMEHeader('')).toStrictEqual({ value: '', params: new Map() })
	})

	it('orders parameters by the first segment of each name and assembles interleaved sections', () => {
		const header = extractMIMEHeader('attachment; title*1=b; size=1; title*0=a; size=9; id="7"')
		expect(Array.from(header.params)).toEqual([
			['title', 'ab'],
			['size', '1'],
			['id', '7'],
		])
	})
})

describe('scanSeparators', () => {
	it.each(SEPARATOR_RULES)(
		'scans structured text as it %s',
		(_title, text, separators, expected) => {
			expect(scanSeparators(text, separators)).toEqual(expected)
		},
	)

	it(
		'scans text of MIME_MAX_HEADER_BYTES code units and throws MSGError RANGE for one more',
		{ timeout: BOUND_BUDGET },
		() => {
			const at = scanSeparators(`${'a'.repeat(MIME_MAX_HEADER_BYTES - 1)};`, ';')
			const past = captureError(() => scanSeparators('a'.repeat(MIME_MAX_HEADER_BYTES + 1), ';'))

			expect(at).toEqual([MIME_MAX_HEADER_BYTES - 1])
			expect(isMSGError(past) && past.code).toBe('RANGE')
			expect(isMSGError(past) && past.context).toEqual({
				length: MIME_MAX_HEADER_BYTES + 1,
				max: MIME_MAX_HEADER_BYTES,
			})
		},
	)
})

describe('scanDelimiters', () => {
	it.each(DELIMITER_SCANS)('scans %s', (_title, body, boundary, expected) => {
		expect(scanDelimiters(asciiBytes(body), boundary)).toStrictEqual(
			expected.map(([start, end, final]) => ({ start, end, final })),
		)
	})

	it(
		'answers [] for a boundary of MIME_MAX_HEADER_BYTES code units and throws MSGError RANGE for one more',
		{ timeout: BOUND_BUDGET },
		() => {
			const at = scanDelimiters(new Uint8Array(0), 'b'.repeat(MIME_MAX_HEADER_BYTES))
			const past = captureError(() =>
				scanDelimiters(new Uint8Array(0), 'b'.repeat(MIME_MAX_HEADER_BYTES + 1)),
			)

			expect(at).toEqual([])
			expect(isMSGError(past) && past.code).toBe('RANGE')
			expect(isMSGError(past) && past.context).toEqual({
				length: MIME_MAX_HEADER_BYTES + 1,
				max: MIME_MAX_HEADER_BYTES,
			})
		},
	)
})

describe('requireMIMEHeaderLength', () => {
	it(
		'returns at MIME_MAX_HEADER_BYTES code units and throws MSGError RANGE for one more',
		{ timeout: BOUND_BUDGET },
		() => {
			const at = captureError(() => requireMIMEHeaderLength('a'.repeat(MIME_MAX_HEADER_BYTES)))
			const past = captureError(() =>
				requireMIMEHeaderLength('a'.repeat(MIME_MAX_HEADER_BYTES + 1)),
			)

			expect(at).toBeUndefined()
			expect(isMSGError(past) && past.code).toBe('RANGE')
			expect(isMSGError(past) && past.context).toEqual({
				length: MIME_MAX_HEADER_BYTES + 1,
				max: MIME_MAX_HEADER_BYTES,
			})
		},
	)
})

describe('removeComments', () => {
	it.each([
		['text/plain (Plain text)', 'text/plain'],
		['John (middle) Doe', 'John Doe'],
		['a(b)c', 'a c'],
		['(a (b) c)x', 'x'],
		['(a \\) b)x', 'x'],
		['"a (b)" c', '"a (b)" c'],
		['<a(b)@x>', '<a(b)@x>'],
		['Jane (x', 'Jane (x'],
		['  plain  ', 'plain'],
		['', ''],
	])('reads %j as %j', (text, expected) => {
		expect(removeComments(text)).toBe(expected)
	})

	it(
		'reads text of MIME_MAX_HEADER_BYTES code units and throws MSGError RANGE for one more',
		{ timeout: BOUND_BUDGET },
		() => {
			const at = removeComments('a'.repeat(MIME_MAX_HEADER_BYTES))
			const past = captureError(() => removeComments('a'.repeat(MIME_MAX_HEADER_BYTES + 1)))

			expect(at.length).toBe(MIME_MAX_HEADER_BYTES)
			expect(isMSGError(past) && past.code).toBe('RANGE')
			expect(isMSGError(past) && past.context).toEqual({
				length: MIME_MAX_HEADER_BYTES + 1,
				max: MIME_MAX_HEADER_BYTES,
			})
		},
	)
})

describe('unquoteText', () => {
	it.each([
		['"Roe, Rick"', 'Roe, Rick'],
		['"a \\"b\\""', 'a "b"'],
		['"a\\\\b"', 'a\\b'],
		['"Roe" Rick', 'Roe Rick'],
		['a\\b', 'a\\b'],
		['(a"b)', '(a"b)'],
		['"abc', '"abc'],
		['"a"b"c', 'ab"c'],
		['', ''],
	])('reads %j as %j', (text, expected) => {
		expect(unquoteText(text)).toBe(expected)
	})

	it(
		'reads text of MIME_MAX_HEADER_BYTES code units and throws MSGError RANGE for one more',
		{ timeout: BOUND_BUDGET },
		() => {
			const at = unquoteText('a'.repeat(MIME_MAX_HEADER_BYTES))
			const past = captureError(() => unquoteText('a'.repeat(MIME_MAX_HEADER_BYTES + 1)))

			expect(at.length).toBe(MIME_MAX_HEADER_BYTES)
			expect(isMSGError(past) && past.code).toBe('RANGE')
			expect(isMSGError(past) && past.context).toEqual({
				length: MIME_MAX_HEADER_BYTES + 1,
				max: MIME_MAX_HEADER_BYTES,
			})
		},
	)
})

describe('decodePercentEncoding', () => {
	it.each([
		['r%C3%A9sum%c3%a9', [0x72, 0xc3, 0xa9, 0x73, 0x75, 0x6d, 0xc3, 0xa9]],
		['100%', [0x31, 0x30, 0x30, 0x25]],
		['%4', [0x25, 0x34]],
		['%G1', [0x25, 0x47, 0x31]],
		['%%41', [0x25, 0x41]],
		['é%41', [0xc3, 0xa9, 0x41]],
		['', []],
	])('decodes %j to its bytes', (text, expected) => {
		expect(Array.from(decodePercentEncoding(text))).toEqual(expected)
	})

	it('encodes a lone surrogate as U+FFFD, where encodeUTF8 refuses the text', () => {
		expect(encodeUTF8('\ud800%41')).toBeUndefined()
		expect(Array.from(decodePercentEncoding('\ud800%41'))).toEqual([0xef, 0xbf, 0xbd, 0x41])
	})
})

describe('extractAddresses', () => {
	it(
		'reads text of MIME_MAX_HEADER_BYTES code units and throws MSGError RANGE for one more',
		{ timeout: BOUND_BUDGET },
		() => {
			const at = extractAddresses('a'.repeat(MIME_MAX_HEADER_BYTES))
			const past = captureError(() => extractAddresses('a'.repeat(MIME_MAX_HEADER_BYTES + 1)))

			expect(at).toHaveLength(1)
			expect(isMSGError(past) && past.code).toBe('RANGE')
			expect(isMSGError(past) && past.context).toEqual({
				length: MIME_MAX_HEADER_BYTES + 1,
				max: MIME_MAX_HEADER_BYTES,
			})
		},
	)

	it.each(ADDRESS_RULES)('extracts an address list as it %s', (_title, value, expected) => {
		expect(extractAddresses(value)).toEqual(expected)
	})
})

describe('decodeMIMEEncoding', () => {
	it('decodes a base64 body, matching the encoding name case-insensitively', () => {
		expect(Array.from(decodeMIMEEncoding(asciiBytes('aGVsbG8='), 'base64'))).toEqual(HELLO)
		expect(Array.from(decodeMIMEEncoding(asciiBytes('aGVs\r\nbG8='), 'BASE64'))).toEqual(HELLO)
	})

	it('decodes a quoted-printable body, matching the encoding name case-insensitively', () => {
		expect(decodeMIMEEncoding(asciiBytes('Caf=C3=A9=\r\n!'), 'Quoted-Printable')).toEqual(
			asciiBytes('Caf\xc3\xa9!'),
		)
	})

	it.each(['7bit', '8bit', 'binary', 'unknown-encoding', ''])(
		'returns every byte unchanged for the %j encoding',
		(encoding) => {
			const every = Uint8Array.from({ length: 256 }, (_, index) => index)
			expect(decodeMIMEEncoding(every, encoding)).toEqual(every)
		},
	)

	it('returns a copy for an identity encoding, so a write to the input leaves the result intact', () => {
		const body = asciiBytes('xbody').subarray(1)
		const decoded = decodeMIMEEncoding(body, 'binary')
		body.fill(0)
		expect(decoded).toEqual(asciiBytes('body'))
		expect(decoded.buffer).not.toBe(body.buffer)
	})
})

describe('decodeMIMEText', () => {
	it.each(MIME_TEXT_CHARSETS)('decodes a %s %s body', (charset, encoding, body, expected) => {
		expect(decodeMIMEText(asciiBytes(body), encoding, charset)).toBe(expected)
	})

	it('decodes a base64 body with the utf-8 charset', () => {
		const body = asciiBytes(btoa(String.fromCharCode(...new TextEncoder().encode('café'))))
		expect(decodeMIMEText(body, 'base64', 'utf-8')).toBe('café')
	})

	it('keeps CRLF line ends in a text body', () => {
		expect(decodeMIMEText(asciiBytes('one\r\ntwo\r\n'), '7bit', 'utf-8')).toBe('one\r\ntwo\r\n')
	})

	it.each(['x-unknown', 'iso-2022-kr', undefined])(
		'decodes strict UTF-8 as UTF-8 when the charset is %s',
		(charset) => {
			expect(decodeMIMEText(new TextEncoder().encode('Café €'), '8bit', charset)).toBe('Café €')
		},
	)

	it.each(['x-unknown', 'iso-2022-kr', undefined])(
		'decodes bytes that are not strict UTF-8 as windows-1252 when the charset is %s',
		(charset) => {
			expect(decodeMIMEText(asciiBytes('Caf\xe9 \x80'), '8bit', charset)).toBe('Café €')
		},
	)

	it('returns an empty string for an empty body', () => {
		expect(decodeMIMEText(new Uint8Array(0), 'base64', 'utf-8')).toBe('')
	})

	it.each([
		['a big-endian byte order mark', 'UTF-16', [0xfe, 0xff, 0x00, 0x48, 0x00, 0x69]],
		['a little-endian byte order mark', 'utf-16', [0xff, 0xfe, 0x48, 0x00, 0x69, 0x00]],
		['no byte order mark as big-endian', ' utf-16 ', [0x00, 0x48, 0x00, 0x69]],
	])('decodes a utf-16 body with %s (RFC 2781 § 4.3)', (_title, charset, body) => {
		expect(decodeMIMEText(new Uint8Array(body), 'binary', charset)).toBe('Hi')
	})
})

describe('decodeMIMEWords', () => {
	it('decodes a Base64 (B) encoded word', () => {
		expect(decodeMIMEWords('=?UTF-8?B?SGVsbG8=?=')).toBe('Hello')
	})

	it('decodes a Quoted-Printable (Q) encoded word', () => {
		expect(decodeMIMEWords('=?UTF-8?Q?Hello_World?=')).toBe('Hello World')
	})

	it('decodes a Quoted-Printable (Q) encoded word with an escaped byte', () => {
		expect(decodeMIMEWords('=?UTF-8?Q?Caf=C3=A9?=')).toBe('Café')
	})

	it('decodes adjacent encoded words, dropping the whitespace between them (RFC 2047 6.2)', () => {
		expect(decodeMIMEWords('=?UTF-8?B?SGVsbG8=?= =?UTF-8?B?IFdvcmxk?=')).toBe('Hello World')
	})

	it('leaves mixed plain text around an encoded word untouched', () => {
		expect(decodeMIMEWords('plain =?UTF-8?B?SGVsbG8=?= more')).toBe('plain Hello more')
	})

	it('returns the input unchanged when there are no encoded words', () => {
		expect(decodeMIMEWords('just plain text')).toBe('just plain text')
	})

	it('drops whitespace between two adjacent encoded words with identical content', () => {
		expect(decodeMIMEWords('=?UTF-8?B?4pyT?= =?UTF-8?B?4pyT?=')).toBe('✓✓')
	})

	it('keeps surrounding spaces for a lone encoded word amid plain text', () => {
		expect(decodeMIMEWords('plain =?UTF-8?B?4pyT?= plain')).toBe('plain ✓ plain')
	})

	it('decodes a word in its declared charset', () => {
		expect(decodeMIMEWords('=?koi8-r?B?8NLJ18XU?=')).toBe('Привет')
		expect(decodeMIMEWords('=?iso-8859-1?Q?Caf=E9?=')).toBe('Café')
	})

	it('decodes a word under a refused charset in the inferred charset', () => {
		expect(decodeMIMEWords('=?x-unknown?Q?Caf=E9?=')).toBe('Café')
	})

	it('decodes a malformed Base64 word without throwing', () => {
		expect(decodeMIMEWords('=?UTF-8?B?SGV!sbG8?=')).toBe('Hello')
	})

	it('decodes a character that two adjacent Base64 words split', () => {
		expect(decodeMIMEWords('=?UTF-8?B?ww==?= =?UTF-8?B?qQ==?=')).toBe('é')
	})

	it('decodes a character that two adjacent Q words split, grouping charsets in any case', () => {
		expect(decodeMIMEWords('=?UTF-8?Q?=C3?=\r\n =?utf-8?Q?=A9?=')).toBe('é')
	})

	it('decodes adjacent words of different charsets each in its own charset', () => {
		expect(decodeMIMEWords('=?iso-8859-1?Q?=E9?= =?UTF-8?Q?=C3=A9?=')).toBe('éé')
	})

	it('drops an RFC 2231 language suffix from a word charset', () => {
		expect(decodeMIMEWords('=?UTF-8*en?Q?Caf=C3=A9?=')).toBe('Café')
	})

	it('decodes a utf-16 word by its byte order mark (RFC 2781 § 4.3)', () => {
		expect(decodeMIMEWords('=?utf-16?B?/v8ASABp?=')).toBe('Hi')
	})

	it('keeps the text between two words that are not adjacent', () => {
		expect(decodeMIMEWords('=?UTF-8?Q?a?= and =?UTF-8?Q?b?=')).toBe('a and b')
		expect(decodeMIMEWords('=?UTF-8?Q?a?==?UTF-8?Q?b?=')).toBe('ab')
	})

	it('decodes a long run of adjacent words as one run', () => {
		expect(decodeMIMEWords('=?a?Q?b?= '.repeat(10_000))).toBe(`${'b'.repeat(10_000)} `)
	})

	it(
		'decodes text of MIME_MAX_HEADER_BYTES code units and throws MSGError RANGE for one more',
		{ timeout: BOUND_BUDGET },
		() => {
			const at = decodeMIMEWords('a'.repeat(MIME_MAX_HEADER_BYTES))
			const past = captureError(() => decodeMIMEWords('a'.repeat(MIME_MAX_HEADER_BYTES + 1)))

			expect(at.length).toBe(MIME_MAX_HEADER_BYTES)
			expect(isMSGError(past) && past.code).toBe('RANGE')
			expect(isMSGError(past) && past.context).toEqual({
				length: MIME_MAX_HEADER_BYTES + 1,
				max: MIME_MAX_HEADER_BYTES,
			})
		},
	)
})

describe('formatEmailAddress', () => {
	it('formats a name and address together', () => {
		expect(formatEmailAddress('Alice', 'alice@example.com')).toBe('Alice <alice@example.com>')
	})

	it('formats an address alone when no name is given', () => {
		expect(formatEmailAddress(undefined, 'alice@example.com')).toBe('alice@example.com')
	})

	it('formats a name alone when no address is given', () => {
		expect(formatEmailAddress('Alice', undefined)).toBe('Alice')
	})

	it('returns an empty string when neither is given', () => {
		expect(formatEmailAddress(undefined, undefined)).toBe('')
	})

	it('throws MSGError RANGE for an address one code unit past HOST_MAX_STRING_LENGTH and formats one at it', () => {
		const name = 'a'.repeat(HOST_MAX_STRING_LENGTH - 3)
		const thrown = captureError(() => formatEmailAddress(name, 'x'))

		expect(isMSGError(thrown) ? [thrown.code, thrown.context] : thrown).toEqual([
			'RANGE',
			{ length: HOST_MAX_STRING_LENGTH + 1, max: HOST_MAX_STRING_LENGTH },
		])
		expect(formatEmailAddress(name.slice(1), 'x')).toHaveLength(HOST_MAX_STRING_LENGTH)
	})
})

describe('messageToHTML', () => {
	it('parses a non-empty HTML body and ignores the text body', () => {
		const document = messageToHTML({ ...EMPTY_MESSAGE, html: '<p>Hi</p>', text: 'Plain' })

		expect(document).toStrictEqual({
			category: 'document',
			children: [
				{
					category: 'element',
					name: 'p',
					attributes: [],
					children: [{ category: 'text', value: 'Hi' }],
				},
			],
		})
	})

	it('keeps every URL and handler attribute of the HTML body', () => {
		const html = '<img src="javascript:x()" onclick="y()"><a href="data:text/html,z">z</a>'

		expect(renderHTML(messageToHTML({ ...EMPTY_MESSAGE, html }))).toBe(html)
	})

	it('parses a whitespace-only HTML body rather than the text body', () => {
		expect(renderHTML(messageToHTML({ ...EMPTY_MESSAGE, html: ' ', text: 'Plain' }))).toBe(' ')
	})

	it('holds a text-only body in one pre element with its line endings and spaces', () => {
		const text = '\r\nLine one\r\n  <b>two</b>\tcell\n\n'

		expect(messageToHTML({ ...EMPTY_MESSAGE, text })).toStrictEqual({
			category: 'document',
			children: [
				{
					category: 'element',
					name: 'pre',
					attributes: [],
					children: [{ category: 'text', value: text }],
				},
			],
		})
	})

	it('returns an empty document for a message with no body', () => {
		expect(messageToHTML(EMPTY_MESSAGE)).toStrictEqual({ category: 'document', children: [] })
	})

	it('returns a document for an HTML body holding HTML_MAX_OPENERS openers', () => {
		const html = '<'.repeat(HTML_MAX_OPENERS)

		expect(messageToHTML({ ...EMPTY_MESSAGE, html }).category).toBe('document')
	})

	it('throws MSGError RANGE for an HTML body holding one opener past HTML_MAX_OPENERS', () => {
		const html = '<'.repeat(HTML_MAX_OPENERS + 1)
		const thrown = captureError(() => messageToHTML({ ...EMPTY_MESSAGE, html }))

		expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
		expect(isMSGError(thrown) && thrown.context).toStrictEqual({
			openers: HTML_MAX_OPENERS + 1,
			max: HTML_MAX_OPENERS,
		})
	})

	it('returns a document for an HTML body of HTML_MAX_LENGTH code units', () => {
		const html = ' '.repeat(HTML_MAX_LENGTH)

		expect(messageToHTML({ ...EMPTY_MESSAGE, html }).category).toBe('document')
	})

	it('throws MSGError RANGE for an HTML body one code unit past HTML_MAX_LENGTH', () => {
		const html = ' '.repeat(HTML_MAX_LENGTH + 1)
		const thrown = captureError(() => messageToHTML({ ...EMPTY_MESSAGE, html }))

		expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
		expect(isMSGError(thrown) && thrown.context).toStrictEqual({
			length: HTML_MAX_LENGTH + 1,
			max: HTML_MAX_LENGTH,
		})
	})

	it('returns a document for a text body of HTML_MAX_LENGTH code units', () => {
		const text = ' '.repeat(HTML_MAX_LENGTH)

		expect(messageToHTML({ ...EMPTY_MESSAGE, text }).children).toHaveLength(1)
	})

	it('throws MSGError RANGE for a text body one code unit past HTML_MAX_LENGTH', () => {
		const text = ' '.repeat(HTML_MAX_LENGTH + 1)
		const thrown = captureError(() => messageToHTML({ ...EMPTY_MESSAGE, text }))

		expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
	})

	it('counts no opener in a text body', () => {
		const text = '<'.repeat(HTML_MAX_OPENERS + 1)

		expect(messageToHTML({ ...EMPTY_MESSAGE, text }).children).toHaveLength(1)
	})

	it('reads the HTML body alone when it is non-empty beside an oversized text body', () => {
		const text = ' '.repeat(HTML_MAX_LENGTH + 1)

		expect(messageToHTML({ ...EMPTY_MESSAGE, html: '<p>Hi</p>', text }).children).toHaveLength(1)
	})
})

describe('scanContentIds', () => {
	it('reads each img cid id once, in document order', () => {
		const document = parseDocument(
			'<img src="cid:b@x"><p><img src="cid:a@x" alt="A"></p><img src="CID:%62@x">',
		)

		expect([...scanContentIds(document)]).toStrictEqual(['b@x', 'a@x'])
	})

	it('reads no id from an element other than img', () => {
		const document = parseDocument(
			'<video src="cid:v@x"></video><a href="cid:l@x">l</a><input type="image" src="cid:i@x">',
		)

		expect([...scanContentIds(document)]).toStrictEqual([])
	})

	it('reads no id from an img without a cid URL', () => {
		const document = parseDocument(
			'<img src="https://example.test/a.png"><img><img src=""><img src="logo.png">',
		)

		expect([...scanContentIds(document)]).toStrictEqual([])
	})

	it('reads an id under an attribute name in any ASCII case', () => {
		expect([...scanContentIds(UPPERCASE_SOURCES)]).toStrictEqual(['chart@example.test'])
	})

	it('returns an empty set for an empty document', () => {
		expect(scanContentIds({ category: 'document', children: [] }).size).toBe(0)
	})
})

describe('rewriteImageSources', () => {
	const sources: ReadonlyMap<string, string> = new Map([['chart@example.test', CHART_URL]])

	it('gives a resolved img its URL at the position of its src', () => {
		const document = parseDocument('<img alt="Chart" src="cid:chart%40example.test" width="10">')

		expect(renderHTML(rewriteImageSources(document, sources))).toBe(
			`<img alt="Chart" src="${CHART_URL}" width="10">`,
		)
	})

	it('removes the src of an img whose id has no URL', () => {
		const document = parseDocument('<img src="cid:missing@example.test" alt="Missing">')

		expect(renderHTML(rewriteImageSources(document, sources))).toBe('<img alt="Missing">')
	})

	it('removes the src of an img that names no cid URL', () => {
		const document = parseDocument(
			`<img src="https://tracker.example.test/p.gif"><img src="${CHART_URL}">`,
		)

		expect(renderHTML(rewriteImageSources(document, sources))).toBe('<img><img>')
	})

	it('removes the src of every other element even when its cid id has a URL', () => {
		const document = parseDocument(
			'<video src="cid:chart@example.test"></video><input type="image" src="cid:chart@example.test">',
		)

		expect(renderHTML(rewriteImageSources(document, sources))).toBe(
			'<video></video><input type="image">',
		)
	})

	it('removes a src attribute named in any ASCII case', () => {
		expect(rewriteImageSources(UPPERCASE_SOURCES, sources).children).toStrictEqual([
			{
				category: 'element',
				name: 'img',
				attributes: [
					{ name: 'src', value: CHART_URL },
					{ name: 'alt', value: 'Chart' },
				],
				children: [],
			},
			{ category: 'element', name: 'img', attributes: [], children: [] },
		])
	})

	it('keeps text and comment nodes', () => {
		const document = parseDocument('<p>Hi<!-- note --> there</p>')

		expect(renderHTML(rewriteImageSources(document, sources))).toBe('<p>Hi<!-- note --> there</p>')
	})

	it('removes every src when no id has a URL', () => {
		const document = parseDocument('<p><img src="cid:chart@example.test" alt="Chart"></p>')

		expect(renderHTML(rewriteImageSources(document, new Map()))).toBe('<p><img alt="Chart"></p>')
	})

	it('leaves the input document unchanged', () => {
		const html =
			'<p><img src="cid:chart@example.test"><img src="https://tracker.example.test/p.gif"></p>'
		const document = parseDocument(html)

		rewriteImageSources(document, sources)

		expect(renderHTML(document)).toBe(html)
	})
})

const ENCLOSED_MESSAGE =
	'From: Inner Sender <inner@example.test>\r\nSubject: =?UTF-8?Q?Caf=C3=A9_notes?=\r\n' +
	'Content-Type: multipart/mixed; boundary="IN"\r\n\r\n' +
	'--IN\r\nContent-Type: text/plain\r\n\r\ninner text\r\n' +
	'--IN\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename="inner.pdf"\r\n\r\n' +
	'PDF\r\n--IN--'
const FORWARD_HEADERS: ReadonlyArray<readonly [string, string]> = [
	['From', 'outer@example.test'],
	['Subject', 'Outer'],
	['Content-Type', 'multipart/mixed; boundary="OUT"'],
]
const FORWARD_BODY =
	'--OUT\r\nContent-Type: text/plain\r\n\r\nouter text\r\n' +
	`--OUT\r\nContent-Type: message/rfc822\r\n\r\n${ENCLOSED_MESSAGE}\r\n--OUT--`
const TWO_LEVELS =
	'Subject: Root\r\nContent-Type: multipart/mixed; boundary="R"\r\n\r\n' +
	'--R\r\nContent-Type: text/plain\r\n\r\nroot text\r\n' +
	'--R\r\nContent-Type: message/rfc822\r\n\r\n' +
	'Subject: First\r\nContent-Type: multipart/mixed; boundary="F"\r\n\r\n' +
	'--F\r\nContent-Type: text/plain\r\n\r\nfirst text\r\n' +
	'--F\r\nContent-Type: message/rfc822\r\n\r\nSubject: Deep\r\n\r\ndeep text\r\n--F--\r\n' +
	'--R\r\nContent-Type: message/rfc822\r\n\r\nSubject: Second\r\n\r\nsecond text\r\n--R--'
const RELATED_HEADERS: ReadonlyArray<readonly [string, string]> = [
	['Subject', 'Related'],
	['Content-Type', 'multipart/related; boundary="REL"'],
]
const RELATED_BODY =
	'--REL\r\nContent-Type: text/html\r\n\r\n<img src="cid:x">\r\n' +
	'--REL\r\nContent-Type: image/png\r\nContent-Transfer-Encoding: base64\r\nContent-ID: <x>\r\n\r\n' +
	'iVBORw==\r\n--REL--'
const ATTACHMENT_NAMES: ReadonlyArray<readonly [string, string, string, string]> = [
	[
		'the filename parameter before the name parameter and the subject',
		'Content-Type: message/rfc822; name="n.eml"\r\nContent-Disposition: attachment; filename="f.eml"',
		'Subject: S\r\n\r\nx',
		'f.eml',
	],
	[
		'the name parameter before the subject',
		'Content-Type: message/rfc822; name="n.eml"',
		'Subject: S\r\n\r\nx',
		'n.eml',
	],
	[
		'the decoded subject of an enclosed message',
		'Content-Type: message/rfc822',
		'Subject: =?UTF-8?B?Q2Fmw6k=?=\r\n\r\nx',
		'Café.eml',
	],
	[
		'the fallback for an enclosed message with no subject',
		'Content-Type: message/rfc822',
		'From: a@x.test\r\n\r\nx',
		FALLBACK_ATTACHMENT_NAME,
	],
	[
		'the fallback for an empty enclosure',
		'Content-Type: message/rfc822',
		'',
		FALLBACK_ATTACHMENT_NAME,
	],
	[
		'the name parameter of an inline leaf',
		'Content-Type: application/pdf; name="inline.pdf"\r\nContent-Disposition: inline',
		'PDF',
		'inline.pdf',
	],
	[
		'the filename parameter of an inline leaf before its name parameter',
		'Content-Type: application/pdf; name="n.pdf"\r\nContent-Disposition: inline; filename="f.pdf"',
		'PDF',
		'f.pdf',
	],
	[
		'the fallback for a leaf with a subject header of its own',
		'Content-Type: application/pdf\r\nSubject: Not a message',
		'PDF',
		FALLBACK_ATTACHMENT_NAME,
	],
]
const HELPER_CONTENT_IDS: ReadonlyArray<readonly [string, string | undefined]> = [
	['<x>', 'x'],
	['<part1.abc@example.test>', 'part1.abc@example.test'],
	['bare@example.test', 'bare@example.test'],
	['< spaced@example.test >', 'spaced@example.test'],
	[' <outer@example.test> ', 'outer@example.test'],
	['<>', undefined],
]
const UNNAMED_LEAVES: readonly string[] = [
	'text/calendar',
	'application/octet-stream',
	'message/partial; id="a"; number=1',
	'message/external-body; access-type=URL',
	'text/rfc822-headers',
]
const LITERAL_WORD_NAMES: ReadonlyArray<readonly [string, string]> = [
	['filename', "Content-Disposition: attachment; filename*=UTF-8''%3D%3Futf-8%3FQ%3Fx%3F%3D.txt"],
	['name', "Content-Type: application/pdf; name*=UTF-8''%3D%3Futf-8%3FQ%3Fx%3F%3D.txt"],
]
const PAST_BOUND_TEXT = 'a'.repeat(MIME_MAX_HEADER_BYTES + 1)
const PAST_BOUND: ReadonlyArray<readonly [string, MIMEPart]> = [
	[
		'from on the root',
		{
			headers: new Map([['from', { value: PAST_BOUND_TEXT, params: new Map() }]]),
			body: new Uint8Array(),
			parts: [],
		},
	],
	[
		'to on the root',
		{
			headers: new Map([['to', { value: PAST_BOUND_TEXT, params: new Map() }]]),
			body: new Uint8Array(),
			parts: [],
		},
	],
	[
		'cc on the root',
		{
			headers: new Map([['cc', { value: PAST_BOUND_TEXT, params: new Map() }]]),
			body: new Uint8Array(),
			parts: [],
		},
	],
	[
		'subject on the root',
		{
			headers: new Map([['subject', { value: PAST_BOUND_TEXT, params: new Map() }]]),
			body: new Uint8Array(),
			parts: [],
		},
	],
	[
		'content-id on an attachment root',
		{
			headers: new Map([
				['content-type', { value: 'application/pdf', params: new Map() }],
				['content-id', { value: PAST_BOUND_TEXT, params: new Map() }],
			]),
			body: new Uint8Array(),
			parts: [],
		},
	],
	[
		'subject on an enclosed message',
		{
			headers: new Map([['content-type', { value: 'message/rfc822', params: new Map() }]]),
			body: new Uint8Array(),
			parts: [
				{
					headers: new Map([['subject', { value: PAST_BOUND_TEXT, params: new Map() }]]),
					body: new Uint8Array(),
					parts: [],
				},
			],
		},
	],
	[
		'boundary on a multipart root with no part',
		{
			headers: new Map([
				[
					'content-type',
					{ value: 'multipart/mixed', params: new Map([['boundary', PAST_BOUND_TEXT]]) },
				],
			]),
			body: new Uint8Array(),
			parts: [],
		},
	],
]

describe('extractMessage', () => {
	it.for(PAST_BOUND)(
		'throws MSGError RANGE for %s one code unit past MIME_MAX_HEADER_BYTES',
		([, part]) => {
			const thrown = captureError(() => extractMessage(part))

			expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
			expect(isMSGError(thrown) && thrown.context).toEqual({
				length: MIME_MAX_HEADER_BYTES + 1,
				max: MIME_MAX_HEADER_BYTES,
			})
		},
	)

	it('extracts from/to/cc/subject/date/text and a disposition attachment', () => {
		const raw = buildEml(
			[
				['From', 'Alice <alice@example.com>'],
				['To', 'bob@example.com, carol@example.com'],
				['Cc', 'dave@example.com'],
				['Subject', 'Hello'],
				['Date', 'Fri, 15 Mar 2024 12:34:56 GMT'],
				['Content-Type', 'multipart/mixed; boundary="AAA"'],
			],
			'--AAA\r\n' +
				'Content-Type: text/plain\r\n\r\n' +
				'Body text\r\n' +
				'--AAA\r\n' +
				'Content-Type: text/plain\r\n' +
				'Content-Disposition: attachment; filename="file.txt"\r\n\r\n' +
				'attachment content\r\n' +
				'--AAA--',
		)

		const part = parseMIMEPart(raw)
		const message = extractMessage(part)

		expect(message.from).toBe('Alice <alice@example.com>')
		expect(message.to).toEqual(['bob@example.com', 'carol@example.com'])
		expect(message.cc).toEqual(['dave@example.com'])
		expect(message.subject).toBe('Hello')
		expect(message.date?.toUTCString()).toBe('Fri, 15 Mar 2024 12:34:56 GMT')
		expect(message.text).toBe('Body text')
		expect(message.html).toBe('')
		expect(message.attachments).toHaveLength(1)
		const [attachment] = message.attachments
		expect(attachment?.name).toBe('file.txt')
		expect(attachment?.mimeType).toBe('text/plain')
		expect(new TextDecoder().decode(requireValue(attachment).bytes)).toBe('attachment content')
	})

	it('extracts from/to/cc/subject/text from a MIME tree', () => {
		const raw = buildEml(
			[
				['From', 'Alice <alice@example.com>'],
				['To', 'bob@example.com'],
				['Subject', 'Hello'],
			],
			'Body text',
		)
		const part = parseMIMEPart(raw)
		const message = extractMessage(part)

		expect(message.from).toBe('Alice <alice@example.com>')
		expect(message.to).toEqual(['bob@example.com'])
		expect(message.subject).toBe('Hello')
		expect(message.text).toBe('Body text')
	})

	it('joins several From mailboxes with a comma and a space', () => {
		const raw = buildEml([['From', '"Roe, Rick" <rick@x.test>, jane@x.test (Jane)']], 'Body')
		expect(extractMessage(parseMIMEPart(raw)).from).toBe('Roe, Rick <rick@x.test>, jane@x.test')
	})

	it('reads one recipient per mailbox from To and Cc lists with groups and comments', () => {
		const raw = buildEml(
			[
				['To', 'Team: a@x.test, "B, Bee" <b@x.test>;, c@x.test (C, Cee)'],
				['Cc', 'undisclosed-recipients:;'],
				['Subject', '=?UTF-8?B?ww==?= =?UTF-8?B?qQ==?=; draft'],
			],
			'Body',
		)
		const message = extractMessage(parseMIMEPart(raw))
		expect(message.to).toEqual(['a@x.test', 'B, Bee <b@x.test>', 'c@x.test'])
		expect(message.cc).toEqual([])
		expect(message.subject).toBe('é; draft')
	})

	it('leaves date undefined when the Date header is absent', () => {
		const raw = buildEml([['Content-Type', 'text/plain']], 'no date here')
		const message = extractMessage(parseMIMEPart(raw))
		expect(message.date).toBeUndefined()
	})

	it('leaves date undefined when the Date header is malformed', () => {
		const raw = buildEml(
			[
				['Date', 'not a real date'],
				['Content-Type', 'text/plain'],
			],
			'body',
		)
		const message = extractMessage(parseMIMEPart(raw))
		expect(message.date).toBeUndefined()
	})

	it('collects an html part separately from a text part', () => {
		const raw = buildEml(
			[['Content-Type', 'multipart/mixed; boundary="BBB"']],
			'--BBB\r\nContent-Type: text/plain\r\n\r\nplain body\r\n' +
				'--BBB\r\nContent-Type: text/html\r\n\r\n<p>html body</p>\r\n--BBB--',
		)
		const message = extractMessage(parseMIMEPart(raw))
		expect(message.text).toBe('plain body')
		expect(message.html).toBe('<p>html body</p>')
	})

	it('decodes a text body in its declared charset', () => {
		const raw = buildEml(
			[['Content-Type', 'text/plain; charset=koi8-r']],
			'\xf0\xd2\xc9\xd7\xc5\xd4',
		)
		expect(extractMessage(parseMIMEPart(raw)).text).toBe('Привет')
	})

	it('decodes a text body with no charset parameter in the inferred charset', () => {
		const raw = buildEml([['Content-Type', 'text/plain']], 'Caf\xe9 \x80')
		expect(extractMessage(parseMIMEPart(raw)).text).toBe('Café €')
	})

	it('keeps an enclosed part as one attachment named for its subject and reads none of its parts', () => {
		const message = extractMessage(parseMIMEPart(buildEml(FORWARD_HEADERS, FORWARD_BODY)))

		expect(message.text).toBe('outer text')
		expect(message.html).toBe('')
		expect(message.attachments).toStrictEqual([
			{ name: 'Café notes.eml', mimeType: 'message/rfc822', bytes: asciiBytes(ENCLOSED_MESSAGE) },
		])
	})

	it('copies the transfer-decoded bytes of a base64 enclosed part', () => {
		const raw = buildEml(
			[['Content-Type', 'multipart/mixed; boundary="B"']],
			'--B\r\nContent-Type: message/global\r\nContent-Transfer-Encoding: base64\r\n\r\n' +
				`${btoa(ENCLOSED_MESSAGE)}\r\n--B--`,
		)
		const [attachment] = extractMessage(parseMIMEPart(raw)).attachments
		expect(attachment?.mimeType).toBe('message/global')
		expect(attachment?.bytes).toStrictEqual(asciiBytes(ENCLOSED_MESSAGE))
	})

	it.each(ATTACHMENT_NAMES)('names an attachment from %s', (_title, headers, body, expected) => {
		const raw = buildEml(
			[['Content-Type', 'multipart/mixed; boundary="N"']],
			`--N\r\n${headers}\r\n\r\n${body}\r\n--N--`,
		)
		expect(extractMessage(parseMIMEPart(raw)).attachments.map((entry) => entry.name)).toEqual([
			expected,
		])
	})

	it.each(HELPER_CONTENT_IDS)('reads the Content-ID %j as the id %j', (contentId, expected) => {
		const raw = buildEml(
			[['Content-Type', 'multipart/mixed; boundary="I"']],
			`--I\r\nContent-Type: application/pdf\r\nContent-ID: ${contentId}\r\n` +
				'Content-Disposition: attachment; filename="named.pdf"\r\n\r\nPDF\r\n--I--',
		)
		const [attachment] = extractMessage(parseMIMEPart(raw)).attachments
		expect(attachment?.id).toBe(expected)
		expect(attachment !== undefined && 'id' in attachment).toBe(expected !== undefined)
	})

	it.each([
		['<logo@example.test> (company logo)', 'logo@example.test'],
		['(company logo) <logo@example.test>', 'logo@example.test'],
	])('reads the Content-ID %j without its comment as the id %j', (contentId, expected) => {
		const raw = buildEml(
			[
				['Content-Type', 'image/png'],
				['Content-ID', contentId],
			],
			'PNG',
		)
		expect(extractMessage(parseMIMEPart(raw)).attachments[0]?.id).toBe(expected)
	})

	it('omits the id of an attachment with no Content-ID', () => {
		const [attachment] = extractMessage(
			parseMIMEPart(buildEml([['Content-Type', 'application/pdf']], 'PDF')),
		).attachments
		expect(attachment).toStrictEqual({
			name: FALLBACK_ATTACHMENT_NAME,
			mimeType: 'application/pdf',
			bytes: asciiBytes('PDF'),
		})
	})

	it('reaches an unnamed inline image of a multipart/related message with its id and decoded bytes', () => {
		const message = extractMessage(parseMIMEPart(buildEml(RELATED_HEADERS, RELATED_BODY)))
		expect(message.html).toBe('<img src="cid:x">')
		expect(message.attachments).toStrictEqual([
			{
				name: FALLBACK_ATTACHMENT_NAME,
				mimeType: 'image/png',
				bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
				id: 'x',
			},
		])
	})

	it.each(UNNAMED_LEAVES)('keeps an unnamed %s leaf as an attachment', (contentType) => {
		const raw = buildEml(
			[['Content-Type', 'multipart/mixed; boundary="U"']],
			`--U\r\nContent-Type: text/plain\r\n\r\nbody\r\n--U\r\nContent-Type: ${contentType}\r\n\r\nDATA\r\n--U--`,
		)
		const message = extractMessage(parseMIMEPart(raw))
		expect(message.text).toBe('body')
		expect(message.attachments).toStrictEqual([
			{
				name: FALLBACK_ATTACHMENT_NAME,
				mimeType: contentType.split(';')[0],
				bytes: asciiBytes('DATA'),
			},
		])
	})

	it.each(CHILDLESS_CONTAINERS)(
		'reads a childless multipart container with %s',
		(_title, headers, body, text, attachments) => {
			const message = extractMessage(parseMIMEPart(buildEml(headers, body)))
			expect(message.text).toBe(text)
			expect(message.html).toBe('')
			expect(message.attachments.map((entry) => entry.bytes)).toStrictEqual(
				attachments.map(asciiBytes),
			)
			expect(message.attachments.map((entry) => entry.mimeType)).toStrictEqual(
				attachments.map(() => 'multipart/mixed'),
			)
		},
	)

	it.each(NESTED_CONTAINERS)('reads %s', (_title, headers, body, text) => {
		const message = extractMessage(parseMIMEPart(buildEml(headers, body)))
		expect(message.text).toBe(text)
		expect(message.attachments).toEqual([])
	})

	it('reads an inline text part with a Content-ID as body text', () => {
		const raw = buildEml(
			[['Content-Type', 'multipart/related; boundary="R"']],
			'--R\r\nContent-Type: text/plain\r\nContent-Disposition: inline\r\nContent-ID: <t>\r\n\r\nbody\r\n--R--',
		)
		const message = extractMessage(parseMIMEPart(raw))
		expect(message.text).toBe('body')
		expect(message.attachments).toEqual([])
	})

	it('reads a part whose type value is empty as text/plain in its charset', () => {
		const raw = buildEml([['Content-Type', '; charset=koi8-r']], '\xf0\xd2\xc9\xd7\xc5\xd4')
		const message = extractMessage(parseMIMEPart(raw))
		expect(message.text).toBe('Привет')
		expect(message.attachments).toEqual([])
	})

	it.each(LITERAL_WORD_NAMES)(
		'reads a literal encoded word in the %s parameter once',
		(_title, header) => {
			const raw = buildEml(
				[['Content-Type', 'multipart/mixed; boundary="W"']],
				`--W\r\n${header}\r\n\r\nx\r\n--W--`,
			)
			expect(extractMessage(parseMIMEPart(raw)).attachments.map((entry) => entry.name)).toEqual([
				'=?utf-8?Q?x?=.txt',
			])
		},
	)

	it('keeps a root part of a non-text type as the one attachment', () => {
		const message = extractMessage(
			parseMIMEPart(buildEml([['Content-Type', 'application/pdf; name="whole.pdf"']], 'PDF')),
		)
		expect(message.text).toBe('')
		expect(message.attachments.map((entry) => [entry.name, entry.mimeType])).toEqual([
			['whole.pdf', 'application/pdf'],
		])
	})

	it('keeps every byte of an 8bit attachment', () => {
		const every = String.fromCharCode(...Array.from({ length: 256 }, (_, index) => index))
		const raw = buildEml(
			[['Content-Type', 'multipart/mixed; boundary="CCC"']],
			'--CCC\r\nContent-Type: application/octet-stream\r\nContent-Transfer-Encoding: 8bit\r\n' +
				`Content-Disposition: attachment; filename="all.bin"\r\n\r\n${every}\r\n--CCC--`,
		)
		const [attachment] = extractMessage(parseMIMEPart(raw)).attachments
		expect(Array.from(requireValue(attachment).bytes)).toEqual(
			Array.from({ length: 256 }, (_, index) => index),
		)
	})
})

describe('collectMessages', () => {
	it('returns the root message alone when no part encloses a message', () => {
		const root = parseMIMEPart(buildEml([['Subject', 'Only']], 'Body'))
		expect(collectMessages(root)).toStrictEqual([extractMessage(root)])
	})

	it('yields an enclosed message after the root with its own fields and attachments', () => {
		const messages = collectMessages(parseMIMEPart(buildEml(FORWARD_HEADERS, FORWARD_BODY)))

		expect(messages).toHaveLength(2)
		const [outer, inner] = messages
		expect(outer?.subject).toBe('Outer')
		expect(outer?.text).toBe('outer text')
		expect(outer?.attachments.map((entry) => entry.bytes)).toStrictEqual([
			asciiBytes(ENCLOSED_MESSAGE),
		])
		expect(inner?.from).toBe('Inner Sender <inner@example.test>')
		expect(inner?.subject).toBe('Café notes')
		expect(inner?.text).toBe('inner text')
		expect(inner?.attachments).toStrictEqual([
			{ name: 'inner.pdf', mimeType: 'application/pdf', bytes: asciiBytes('PDF') },
		])
	})

	it('orders two levels of enclosure and two siblings depth-first in document order', () => {
		const messages = collectMessages(parseMIMEPart(asciiBytes(TWO_LEVELS)))
		expect(messages.map((message) => [message.subject, message.text])).toEqual([
			['Root', 'root text'],
			['First', 'first text'],
			['Deep', 'deep text'],
			['Second', 'second text'],
		])
		expect(messages.map((message) => message.attachments.length)).toEqual([2, 1, 0, 0])
	})

	it('finds an enclosed message inside a nested multipart before a later sibling', () => {
		const raw = asciiBytes(
			'Subject: Root\r\nContent-Type: multipart/mixed; boundary="M"\r\n\r\n' +
				'--M\r\nContent-Type: multipart/alternative; boundary="A"\r\n\r\n' +
				'--A\r\nContent-Type: text/plain\r\n\r\nroot text\r\n' +
				'--A\r\nContent-Type: message/rfc822\r\n\r\nSubject: Inside\r\n\r\ninside\r\n--A--\r\n' +
				'--M\r\nContent-Type: message/rfc822\r\n\r\nSubject: After\r\n\r\nafter\r\n--M--',
		)
		expect(collectMessages(parseMIMEPart(raw)).map((message) => message.subject)).toEqual([
			'Root',
			'Inside',
			'After',
		])
	})

	it('reads a base64 message/global enclosure as a message', () => {
		const raw = buildEml(
			[['Content-Type', 'multipart/mixed; boundary="G"']],
			'--G\r\nContent-Type: message/global\r\nContent-Transfer-Encoding: base64\r\n\r\n' +
				`${btoa('Subject: Caf\xc3\xa9\r\n\r\nglobal text')}\r\n--G--`,
		)
		const [, inner] = collectMessages(parseMIMEPart(raw))
		expect(inner?.subject).toBe('Café')
		expect(inner?.text).toBe('global text')
	})

	it('keeps an empty enclosure as an attachment and yields no message for it', () => {
		const raw = buildEml(
			[['Content-Type', 'multipart/mixed; boundary="E"']],
			'--E\r\nContent-Type: message/rfc822\r\n\r\n\r\n--E--',
		)
		const messages = collectMessages(parseMIMEPart(raw))
		expect(messages).toHaveLength(1)
		expect(messages[0]?.attachments).toStrictEqual([
			{ name: FALLBACK_ATTACHMENT_NAME, mimeType: 'message/rfc822', bytes: new Uint8Array(0) },
		])
	})

	it('yields a truncated enclosed message without throwing', () => {
		const raw = buildEml(
			[
				['Subject', 'Outer'],
				['Content-Type', 'multipart/mixed; boundary="T"'],
			],
			'--T\r\nContent-Type: message/rfc822\r\n\r\nSubject: Cut\r\nFrom: cut@exa',
		)
		expect(collectMessages(parseMIMEPart(raw)).map((message) => message.subject)).toEqual([
			'Outer',
			'Cut',
		])
	})

	it('chains a message whose root part is itself an enclosure', () => {
		const raw = asciiBytes(
			'Subject: Wrapper\r\nContent-Type: message/rfc822\r\n\r\n' +
				'Subject: Middle\r\nContent-Type: message/rfc822\r\n\r\nSubject: Core\r\n\r\ncore text',
		)
		const messages = collectMessages(parseMIMEPart(raw))
		expect(messages.map((message) => [message.subject, message.text])).toEqual([
			['Wrapper', ''],
			['Middle', ''],
			['Core', 'core text'],
		])
		expect(messages.map((message) => message.attachments.map((entry) => entry.name))).toEqual([
			['Middle.eml'],
			['Core.eml'],
			[],
		])
	})
})
