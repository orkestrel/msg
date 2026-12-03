import { describe, expect, it } from 'vitest'
import { decodeBase64, decodeUTF16LE } from '@orkestrel/codec'
import {
	isMSGFile,
	MSG_FILE_HEADER,
	truncateAtNull,
	readUTF16String,
	decodeText,
	supportsEncoding,
	inferCharset,
	decodeMIMEBase64,
	decodeQuotedPrintable,
	fileTimeToUTCString,
	toHexLower,
	readMicrosoftUUID,
	roundUpToMultiple,
	computeSectors,
	compareCFBName,
	detectFormat,
	parseMIMEHeaders,
	decodeMIMEEncoding,
	decodeMIMEText,
	decodeMIMEWords,
	formatEmailAddress,
	inferExtension,
	isMSGError,
} from '@src/core'
import { captureError, requireValue } from '@orkestrel/test'
import { asciiBytes } from '../../setup.js'
import { readFixture } from '../../setupServer.js'

// helpers.ts is the root-level exported utility surface for @src/core — the pure
// leaves `.claude/rules/architecture.md` § Functions and orchestration places there,
// with no instance state. Each exported helper gets its own describe block covering
// happy path, edge cases, and error paths. `asciiBytes` writes each character as the
// byte of its code unit, so a `\xNN` escape in its text is the byte 0xNN.

const HELLO = [104, 101, 108, 108, 111]
const REPLACEMENT = String.fromCodePoint(0xfffd)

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

describe('isMSGFile', () => {
	it('returns true for a real CFB fixture', () => {
		const bytes = readFixture('test.msg')
		expect(isMSGFile(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength))).toBe(true)
	})

	it('returns true for the CFB magic header', () => {
		const header = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
		expect(isMSGFile(new DataView(header.buffer))).toBe(true)
	})

	it('returns false for arbitrary ascii bytes', () => {
		const bytes = asciiBytes('not a compound file at all')
		expect(isMSGFile(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength))).toBe(false)
	})

	it('returns false for an empty buffer', () => {
		const bytes = new Uint8Array(0)
		expect(isMSGFile(new DataView(bytes.buffer))).toBe(false)
	})

	it('keeps answering after a consumer tries to write the published signature', () => {
		// MSG_FILE_HEADER reaches consumers through the barrel and isMSGFile reads it on
		// every call, so an accepted write would break the check for the rest of the process.
		expect(Reflect.set(MSG_FILE_HEADER, 0, 0x00)).toBe(false)
		expect(MSG_FILE_HEADER[0]).toBe(0xd0)

		const bytes = readFixture('test.msg')
		expect(isMSGFile(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength))).toBe(true)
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
})

describe('parseMIMEHeaders', () => {
	it('parses multiple headers case-insensitively', () => {
		const headers = parseMIMEHeaders('Subject: Hello\r\nFROM: alice@example.com\r\n')
		expect(headers.get('subject')?.value).toBe('Hello')
		expect(headers.get('from')?.value).toBe('alice@example.com')
	})

	it('joins a folded continuation line onto the previous header', () => {
		const headers = parseMIMEHeaders('Subject: Hello\r\n World\r\n')
		expect(headers.get('subject')?.value).toBe('Hello World')
	})

	it('joins a tab-indented continuation line', () => {
		const headers = parseMIMEHeaders('Subject: Hello\r\n\tWorld\r\n')
		expect(headers.get('subject')?.value).toBe('Hello World')
	})

	it('parses content-type parameters', () => {
		const headers = parseMIMEHeaders('Content-Type: text/plain; charset="utf-8"\r\n')
		const header = requireValue(headers.get('content-type'))
		expect(header.value).toBe('text/plain')
		expect(header.params.get('charset')).toBe('utf-8')
	})

	it('keeps only the first occurrence of a repeated header', () => {
		const headers = parseMIMEHeaders('X-Test: first\r\nX-Test: second\r\n')
		expect(headers.get('x-test')?.value).toBe('first')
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
})
