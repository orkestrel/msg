import type { EmailFormat, MIMEHeader } from './types.js'
import { isUTF8 } from '@orkestrel/codec'
import { attempt, isSafeInteger } from '@orkestrel/contract'
import { MSGError } from './errors.js'
import {
	EML_EXTENSIONS,
	EML_MIME_TYPES,
	FALLBACK_CHARSET,
	MIME_EXTENSIONS,
	MSG_EXTENSIONS,
	MSG_FILE_HEADER,
	MSG_MIME_TYPES,
	UTF16LE_DECODER,
} from './constants.js'

// === MSG Helpers

/**
 * Truncates a string at its first `\0` character.
 *
 * @param text - Input string
 * @returns The text before the first NUL, or the whole text when it carries none
 */
export function truncateAtNull(text: string): string {
	const index = text.indexOf('\0')
	if (index !== -1) {
		return text.substring(0, index)
	}
	return text
}

/**
 * Reads a UTF-16LE string out of a `DataView` through the host decoder, throwing when the
 * requested range is not a whole count of code units inside the view's bounds.
 *
 * @remarks
 * An unpaired surrogate reads U+FFFD, where `decodeUTF16LE` from `@orkestrel/codec` refuses the
 * bytes, and a leading byte order mark is kept as U+FEFF.
 *
 * @param view - DataView to read from
 * @param offset - Byte offset to start reading
 * @param charCount - Number of UTF-16 code units to read
 * @returns Decoded string
 * @throws {@link MSGError} with code `MALFORMED` when `charCount` is not a non-negative safe
 * integer or the requested range exceeds the view's bounds
 */
export function readUTF16String(view: DataView, offset: number, charCount: number): string {
	const end = offset + charCount * 2
	if (!isSafeInteger(charCount) || charCount < 0 || offset < 0 || end > view.byteLength) {
		throw new MSGError('MALFORMED', 'UTF-16 string range is not a whole in-bounds unit count', {
			offset,
			charCount,
			byteLength: view.byteLength,
		})
	}
	// The copy sits on a fresh ArrayBuffer, which every host decoder accepts.
	const bytes = new Uint8Array(view.buffer, view.byteOffset + offset, charCount * 2).slice()
	return UTF16LE_DECODER.decode(bytes)
}

/**
 * Converts a Windows FILETIME (100-ns ticks since 1601-01-01) to a UTC date string.
 *
 * @remarks
 * Combines the low and high 32-bit halves with `BigInt`, so the 64-bit interval count never loses
 * precision to float64 rounding.
 *
 * @param low - Low 32 bits of FILETIME
 * @param high - High 32 bits of FILETIME
 * @returns UTC date string
 */
export function fileTimeToUTCString(low: number, high: number): string {
	const fileTime = BigInt(low >>> 0) + (BigInt(high >>> 0) << 32n)
	const unixMs = (fileTime - 116444736000000000n) / 10000n
	return new Date(Number(unixMs)).toUTCString()
}

/**
 * Converts a number to a zero-padded lowercase hex string of the requested digit count.
 *
 * @param value - Number to convert
 * @param length - Minimum hex string length (zero-padded)
 * @returns Lowercase hex string
 */
export function toHexLower(value: number, length: number): string {
	const hex = '0123456789abcdef'
	const digits = Array.from({ length: Math.max(0, Math.ceil(length)) }, (_, index) => {
		if (index >= 8) return '0'
		const shifted = value >>> (index * 4)
		return hex.charAt(shifted & 15)
	})
	return digits.reverse().join('')
}

/**
 * Reads a mixed-endian Microsoft UUID starting at an offset in a byte array, throwing past the
 * array's bounds.
 *
 * @param bytes - Byte array containing the UUID
 * @param offset - Byte offset to start reading
 * @returns UUID string in lowercase
 * @throws {@link MSGError} with code `RANGE` when the UUID range exceeds the
 * array's bounds
 */
export function readMicrosoftUUID(bytes: Uint8Array, offset: number): string {
	const order = [3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15]
	return order
		.map((relative, index) => {
			const separator = index === 4 || index === 6 || index === 8 || index === 10 ? '-' : ''
			const byte = bytes[offset + relative]
			if (byte === undefined) {
				throw new MSGError('RANGE', 'UUID byte offset is out of range', {
					offset: offset + relative,
				})
			}
			return separator + toHexLower(byte, 2)
		})
		.join('')
}

/**
 * Reports whether a `DataView`'s first 8 bytes match the CFB magic signature.
 *
 * @param view - DataView to check
 * @returns True if the first 8 bytes match the CFB signature; false otherwise
 */
export function isMSGFile(view: DataView): boolean {
	if (view.byteLength < MSG_FILE_HEADER.length) return false
	return MSG_FILE_HEADER.every((byte, index) => view.getUint8(index) === byte)
}

// === MSGBurner Helpers

/**
 * Rounds a value up to the nearest multiple of a boundary, which must be a power of 2.
 *
 * @param value - Number to round
 * @param boundary - Must be a power of 2
 * @returns Rounded value
 */
export function roundUpToMultiple(value: number, boundary: number): number {
	return (value + boundary - 1) & ~(boundary - 1)
}

/**
 * Computes how many sectors of a given size hold a byte count, answering 0 for a count at or
 * below zero.
 *
 * @param bytes - Total byte count
 * @param sectorSize - Sector size in bytes
 * @returns Number of sectors (0 when bytes ≤ 0)
 */
export function computeSectors(bytes: number, sectorSize: number): number {
	if (bytes <= 0) return 0
	return roundUpToMultiple(bytes, sectorSize) / sectorSize
}

/**
 * Orders two directory names as the compound file format requires, comparing by UTF-16 length
 * first and then by uppercased code points.
 *
 * @param a - First name
 * @param b - Second name
 * @returns Negative, zero, or positive
 */
export function compareCFBName(a: string, b: string): number {
	const diff = a.length - b.length
	if (diff !== 0) return diff
	const x = a.toUpperCase()
	const y = b.toUpperCase()
	if (x > y) return 1
	if (x < y) return -1
	return 0
}

// === Text Codings

/**
 * Decodes bytes as text in the encoding a WHATWG Encoding Standard label names, through the
 * host's non-fatal `TextDecoder`, answering `undefined` when the host refuses the label.
 *
 * @remarks
 * An ill-formed byte sequence decodes as U+FFFD and a leading byte order mark is stripped, as the
 * Encoding Standard's decode does. The standard maps `latin1`, `iso-8859-1`, and `us-ascii` to
 * `windows-1252`, and refuses a replacement label such as `iso-2022-kr`. A view over a
 * `SharedArrayBuffer` or a resizable `ArrayBuffer` decodes from a copy, because a browser's
 * decoder refuses such a view.
 *
 * @param bytes - Bytes to decode
 * @param label - Encoding label, case-insensitive, such as `'utf-8'` or `'koi8-r'`
 * @returns The decoded text, or `undefined` when the host decodes no text under `label`
 *
 * @example
 * ```ts
 * decodeText(new Uint8Array([0x93, 0x41, 0x94]), 'windows-1252') // '“A”'
 * decodeText(new Uint8Array([0x41]), 'x-unknown') // undefined
 * ```
 */
export function decodeText(bytes: Uint8Array, label: string): string | undefined {
	const decoder = attempt(() => new TextDecoder(label))
	if (!decoder.success) return undefined
	const view =
		bytes.buffer instanceof ArrayBuffer && !bytes.buffer.resizable ? bytes : new Uint8Array(bytes)
	return decoder.value.decode(view)
}

/**
 * Checks whether the host's `TextDecoder` decodes text under an encoding label.
 *
 * @param label - Encoding label, case-insensitive
 * @returns True if the host constructs a decoder for `label`; false otherwise, a WHATWG
 * replacement label such as `'iso-2022-kr'` included
 *
 * @example
 * ```ts
 * supportsEncoding('utf-8') // true
 * supportsEncoding('x-unknown') // false
 * ```
 */
export function supportsEncoding(label: string): boolean {
	return attempt(() => new TextDecoder(label)).success
}

/**
 * Infers the charset a byte run with no usable label decodes in: `'utf-8'` when the bytes are
 * strict UTF-8, and {@link FALLBACK_CHARSET} otherwise.
 *
 * @param bytes - Bytes whose charset no label names
 * @returns `'utf-8'` or {@link FALLBACK_CHARSET}
 *
 * @example
 * ```ts
 * inferCharset(new Uint8Array([0x43, 0x61, 0x66, 0xc3, 0xa9])) // 'utf-8'
 * inferCharset(new Uint8Array([0x43, 0x61, 0x66, 0xe9])) // 'windows-1252'
 * ```
 */
export function inferCharset(bytes: Uint8Array): string {
	return isUTF8(bytes) ? 'utf-8' : FALLBACK_CHARSET
}

/**
 * Decodes a MIME Base64 body into bytes as RFC 2045 § 6.8 reads it, ignoring every character
 * outside the Base64 alphabet, and never throws.
 *
 * @remarks
 * The bytes read as `windows-1252` text, one character per byte. Decoding stops at the first `=`,
 * a lone trailing character carries less than one byte and is dropped, and unused trailing bits
 * are discarded, so line-wrapped text, missing padding, and a non-zero trailing bit all decode.
 * `decodeBase64` from `@orkestrel/codec` refuses each of those inputs.
 *
 * @param bytes - The encoded body
 * @returns The decoded bytes
 *
 * @example
 * ```ts
 * decodeMIMEBase64(new TextEncoder().encode('aGVs\r\nbG8')) // Uint8Array [104, 101, 108, 108, 111]
 * ```
 */
export function decodeMIMEBase64(bytes: Uint8Array): Uint8Array {
	const text = (decodeText(bytes, 'windows-1252') ?? '').replace(/[^A-Za-z0-9+/=]/g, '')
	const padding = text.indexOf('=')
	const data = padding === -1 ? text : text.slice(0, padding)
	const binary = atob(data.length % 4 === 1 ? data.slice(0, -1) : data)
	const decoded = new Uint8Array(binary.length)
	for (let index = 0; index < binary.length; index++) decoded[index] = binary.charCodeAt(index)
	return decoded
}

/**
 * Decodes a quoted-printable body into bytes as RFC 2045 § 6.7 reads it, and never throws.
 *
 * @remarks
 * `=` followed by two hex digits in either case decodes to that byte. `=` followed by optional
 * spaces or tabs and a line end (CRLF or LF) is a soft line break and is removed. Spaces and tabs
 * before a line end are deleted. Any other `=`, one at the end of the input included, stays a
 * literal `=`, and every other byte, each line end included, is kept.
 *
 * @param bytes - The encoded body
 * @returns The decoded bytes
 *
 * @example
 * ```ts
 * decodeQuotedPrintable(new TextEncoder().encode('Caf=C3=A9=\r\n!')) // the UTF-8 bytes of 'Café!'
 * ```
 */
export function decodeQuotedPrintable(bytes: Uint8Array): Uint8Array {
	const decoded = new Uint8Array(bytes.length)
	let written = 0
	let skip = 0
	for (let index = 0; index < bytes.length; index++) {
		if (index < skip) continue
		const byte = bytes[index] ?? 0
		const equals = byte === 0x3d
		if (!equals && byte !== 0x20 && byte !== 0x09) {
			decoded[written++] = byte
			continue
		}
		const [high = -1, low = -1] = equals
			? Array.from(bytes.subarray(index + 1, index + 3), (code) =>
					code >= 0x30 && code <= 0x39
						? code - 0x30
						: (code | 0x20) >= 0x61 && (code | 0x20) <= 0x66
							? (code | 0x20) - 0x57
							: -1,
				)
			: []
		if (high >= 0 && low >= 0) {
			decoded[written++] = high * 16 + low
			skip = index + 3
			continue
		}
		const start = equals ? index + 1 : index
		const run = bytes.subarray(start).findIndex((code) => code !== 0x20 && code !== 0x09)
		const end = run === -1 ? bytes.length : start + run
		const lineEnd = bytes[end] === 0x0a ? 1 : bytes[end] === 0x0d && bytes[end + 1] === 0x0a ? 2 : 0
		if (lineEnd > 0) {
			// A soft line break drops its line end; spaces and tabs before a hard one keep it.
			skip = equals ? end + lineEnd : end
			continue
		}
		if (equals) {
			decoded[written++] = byte
			continue
		}
		decoded.set(bytes.subarray(index, end), written)
		written += end - index
		skip = end
	}
	return decoded.slice(0, written)
}

// === EmailParser Helpers

/**
 * Derives the {@link EmailFormat} from a file name, a MIME type, or both, answering `undefined`
 * when neither hints at a format.
 *
 * @param name - File name to inspect
 * @param mime - MIME type to inspect
 * @returns Detected format or undefined
 *
 * @example
 * ```ts
 * detectFormat('message.eml', undefined) // 'eml'
 * detectFormat(undefined, 'application/vnd.ms-outlook') // 'msg'
 * ```
 */
export function detectFormat(
	name: string | undefined,
	mime: string | undefined,
): EmailFormat | undefined {
	const lower = name?.toLowerCase()

	if (lower !== undefined) {
		if (EML_EXTENSIONS.some((extension) => lower.endsWith(extension))) return 'eml'
		if (MSG_EXTENSIONS.some((extension) => lower.endsWith(extension))) return 'msg'
	}

	if (mime !== undefined) {
		if (EML_MIME_TYPES.includes(mime)) return 'eml'
		if (MSG_MIME_TYPES.includes(mime)) return 'msg'
	}

	return undefined
}

/**
 * Parses an RFC 2822 / MIME header block, folding continuation lines.
 *
 * @param text - Raw header text
 * @returns Map of parsed header objects
 */
export function parseMIMEHeaders(text: string): ReadonlyMap<string, MIMEHeader> {
	const initial: ReadonlyArray<{ readonly name: string; readonly parts: readonly string[] }> = []
	const raw = text.split(/\r\n|\n/).reduce((headers, line) => {
		if (line === '') return headers
		const last = headers.at(-1)
		if ((line.startsWith(' ') || line.startsWith('\t')) && last !== undefined) {
			const folded = { name: last.name, parts: [...last.parts, line.trim()] }
			return [...headers.slice(0, -1), folded]
		}
		const colon = line.indexOf(':')
		if (colon === -1) return headers
		const header = {
			name: line.slice(0, colon).trim().toLowerCase(),
			parts: [line.slice(colon + 1).trim()],
		}
		return [...headers, header]
	}, initial)
	const unique = raw.filter(
		(header, index) => raw.findIndex((candidate) => candidate.name === header.name) === index,
	)
	const entries = unique.map(({ name, parts }) => {
		const segments = parts.join(' ').split(';')
		const params = segments.slice(1).flatMap((part) => {
			const segment = part.trim()
			const equal = segment.indexOf('=')
			if (equal === -1) return []
			const key = segment.slice(0, equal).trim().toLowerCase()
			const value = segment.slice(equal + 1).trim()
			const quoted = value.startsWith('"') && value.endsWith('"')
			const unquoted = quoted ? value.slice(1, -1) : value
			return [[key, unquoted] as const]
		})
		return [name, { value: (segments[0] ?? '').trim(), params: new Map(params) }] as const
	})
	return new Map(entries)
}

/**
 * Decodes a MIME body's content transfer encoding into bytes: `base64` through
 * {@link decodeMIMEBase64}, `quoted-printable` through {@link decodeQuotedPrintable}, and a copy
 * of the body for every other encoding, so the result never aliases the input.
 *
 * @param body - The body bytes as the part carries them
 * @param encoding - The `Content-Transfer-Encoding` value, case-insensitive
 * @returns The decoded bytes
 *
 * @example
 * ```ts
 * decodeMIMEEncoding(new TextEncoder().encode('aGk='), 'base64') // Uint8Array [104, 105]
 * ```
 */
export function decodeMIMEEncoding(body: Uint8Array, encoding: string): Uint8Array {
	const transfer = encoding.toLowerCase()
	if (transfer === 'base64') return decodeMIMEBase64(body)
	if (transfer === 'quoted-printable') return decodeQuotedPrintable(body)
	return body.slice()
}

/**
 * Decodes a MIME body to text: undoes its content transfer encoding, then decodes the bytes in
 * `charset` when the host supports it, and in the charset {@link inferCharset} answers when
 * `charset` is absent or refused.
 *
 * @param body - The body bytes as the part carries them
 * @param encoding - The `Content-Transfer-Encoding` value, case-insensitive
 * @param charset - The part's `charset` parameter, or `undefined` when it carries none
 * @returns The decoded text, with the line endings the body carries
 *
 * @example
 * ```ts
 * decodeMIMEText(new TextEncoder().encode('Y2Fm6Q=='), 'base64', 'iso-8859-1') // 'café'
 * ```
 */
export function decodeMIMEText(
	body: Uint8Array,
	encoding: string,
	charset: string | undefined,
): string {
	const transfer = encoding.toLowerCase()
	const bytes =
		transfer === 'base64' || transfer === 'quoted-printable'
			? decodeMIMEEncoding(body, encoding)
			: body
	const declared = charset === undefined ? undefined : decodeText(bytes, charset)
	return declared ?? decodeText(bytes, inferCharset(bytes)) ?? ''
}

/**
 * Decodes the RFC 2047 encoded words (`=?charset?B/Q?...?=`) in a header value, reading the
 * Base64 (`B`) and quoted-printable (`Q`) forms alike.
 *
 * @remarks
 * Each word decodes through {@link decodeMIMEText}: in its own charset when the host supports it,
 * and in the charset {@link inferCharset} answers otherwise.
 *
 * @param text - Header value string potentially containing encoded words
 * @returns Decoded string
 *
 * @example
 * ```ts
 * decodeMIMEWords('=?UTF-8?B?SGVsbG8=?=') // 'Hello'
 * ```
 */
export function decodeMIMEWords(text: string): string {
	// RFC 2047 6.2: linear whitespace between two adjacent encoded-words is
	// part of the encoding, not content — drop it before decoding.
	const collapsed = text.replace(
		/(=\?[^?]+\?[BbQq]\?[^?]*\?=)[ \t\r\n]+(?==\?[^?]+\?[BbQq]\?[^?]*\?=)/g,
		'$1',
	)
	return collapsed.replace(
		/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g,
		(_match, charset: string, enc: string, encoded: string) => {
			const base64 = enc.toUpperCase() === 'B'
			const bytes = new TextEncoder().encode(base64 ? encoded : encoded.replace(/_/g, ' '))
			return decodeMIMEText(bytes, base64 ? 'base64' : 'quoted-printable', charset)
		},
	)
}

/**
 * Formats a display name and an email address into `"Name <email>"`, or into whichever half is
 * present.
 *
 * @param name - Display name
 * @param email - Email address
 * @returns Formatted address string
 */
export function formatEmailAddress(name: string | undefined, email: string | undefined): string {
	const n = name?.trim() ?? ''
	const e = email?.trim() ?? ''
	if (n.length > 0 && e.length > 0) return `${n} <${e}>`
	if (n.length > 0) return n
	return e
}

// === Attachment Helpers

/**
 * Infers an attachment's file extension from its file name or its MIME type, returning the
 * extension with its leading dot and falling back to `.bin`.
 *
 * @param mimeType - MIME type to infer from
 * @param fileName - File name to infer from
 * @returns Inferred extension, or `.bin` when neither hint resolves
 */
export function inferExtension(mimeType?: string, fileName?: string): string {
	if (fileName !== undefined) {
		const lastDotIndex = fileName.lastIndexOf('.')
		if (lastDotIndex !== -1 && lastDotIndex < fileName.length - 1) {
			const ext = fileName.slice(lastDotIndex).toLowerCase()
			if (/^\.[a-z0-9]{1,10}$/.test(ext)) {
				return ext
			}
		}
	}

	if (mimeType !== undefined) {
		const normalized = mimeType.split(';')[0]?.trim().toLowerCase()
		if (normalized !== undefined) {
			const ext = MIME_EXTENSIONS.get(normalized)
			if (ext !== undefined) return ext
		}
	}

	return '.bin'
}
