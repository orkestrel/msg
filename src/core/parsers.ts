import type { MIMEPart } from './types.js'
import { isUTF8 } from '@orkestrel/codec'
import { isSafeInteger } from '@orkestrel/contract'
import { lowercaseASCII, sanitizeURL } from '@orkestrel/html'
import { MSGError } from './errors.js'
import { EML_MAX_BYTES, MIME_ENCLOSED_TYPES, MIME_MAX_DEPTH } from './constants.js'
import {
	decodeMIMEEncoding,
	decodePercentEncoding,
	decodeText,
	extractMIMEHeaders,
	inferCharset,
} from './helpers.js'

// === Content-ID Parsers

/**
 * Parses the `Content-ID` a `cid:` URL names (RFC 2392), answering `undefined` for any other
 * value.
 *
 * @remarks
 * The value passes through `sanitizeURL` from `@orkestrel/html` with `cid` as the one allowed
 * scheme, which decodes character references and strips whitespace and control characters, so
 * `c&#105;d:` and ` cid:` read as `cid:`. The scheme matches in any ASCII case. The text after
 * `cid:` is percent-decoded through {@link decodePercentEncoding} and its bytes decode as UTF-8.
 * A relative URL, another scheme, an empty id, and an id whose bytes are not strict UTF-8 answer
 * `undefined`.
 *
 * @param value - A URL, such as an `img` element's `src` value
 * @returns The id, compared exactly against `EmailAttachment.id`, or `undefined`
 *
 * @example
 * ```ts
 * parseContentId('cid:logo%40example.test') // 'logo@example.test'
 * parseContentId('https://example.test/logo.png') // undefined
 * ```
 */
export function parseContentId(value: string): string | undefined {
	const url = sanitizeURL(value, ['cid'])
	if (lowercaseASCII(url.slice(0, 4)) !== 'cid:' || url.length === 4) return undefined
	const bytes = decodePercentEncoding(url.slice(4))
	return isUTF8(bytes) ? decodeText(bytes, 'utf-8') : undefined
}

// === MIME Parsers

/**
 * Parses the bytes of an RFC 5322 / MIME message or part into a {@link MIMEPart} tree, throwing
 * past {@link MIME_MAX_DEPTH} levels of nesting.
 *
 * @remarks
 * The header block ends at the first empty line, CRLF or bare LF alike, and decodes as UTF-8 when
 * it is strict UTF-8 (RFC 6532) and as `windows-1252` otherwise. Every part's `body` is a view over
 * the bytes after that empty line, and no byte is rewritten. A `multipart/*` part with a non-empty
 * `boundary` splits at its delimiter lines (RFC 2046 § 5.1.1): the line end before a delimiter
 * belongs to the delimiter, the preamble and the epilogue are ignored, an empty part is skipped,
 * and a missing close delimiter ends the last part at the body's end. A part whose type
 * {@link MIME_ENCLOSED_TYPES} lists holds one child, the enclosed message's root part, parsed one
 * level deeper from the body after its `base64` or `quoted-printable` transfer decoding, and from
 * the body itself under any other encoding; a body that decodes to no byte yields no child. The
 * depth bound counts enclosed levels as it counts multipart levels.
 *
 * @param bytes - The part's bytes, header block first
 * @param depth - Nesting depth of this part. Default: `0`
 * @returns Parsed MIMEPart tree
 * @throws {@link MSGError} with code `RANGE` when `depth` is not a non-negative safe integer or
 * `bytes` holds more than {@link EML_MAX_BYTES} bytes, and with code `CYCLE` when nesting exceeds
 * {@link MIME_MAX_DEPTH}
 *
 * @example
 * ```ts
 * const part = parseMIMEPart(new TextEncoder().encode('Subject: Hi\r\n\r\nBody text'))
 * part.headers.get('subject')?.value // 'Hi'
 * ```
 */
export function parseMIMEPart(bytes: Uint8Array, depth = 0): MIMEPart {
	if (!isSafeInteger(depth) || depth < 0) {
		throw new MSGError('RANGE', 'MIME part depth is not a non-negative safe integer', { depth })
	}
	if (depth > MIME_MAX_DEPTH) {
		throw new MSGError('CYCLE', 'MIME part nesting exceeds maximum depth', {
			depth,
			max: MIME_MAX_DEPTH,
		})
	}
	if (bytes.length > EML_MAX_BYTES) {
		throw new MSGError('RANGE', 'MIME part exceeds the maximum byte length', {
			byteLength: bytes.length,
			max: EML_MAX_BYTES,
		})
	}

	let blank = bytes.length
	// Each step moves to the next line start, or past the end when no line feed remains.
	for (let line = 0; line < bytes.length; line = bytes.indexOf(0x0a, line) + 1 || bytes.length) {
		if (bytes[line] === 0x0a || (bytes[line] === 0x0d && bytes[line + 1] === 0x0a)) {
			blank = line
			break
		}
	}
	const header = bytes.subarray(0, blank)
	const body = bytes.subarray(blank + (bytes[blank] === 0x0a ? 1 : 2))

	const headers = extractMIMEHeaders(decodeText(header, inferCharset(header)) ?? '')
	const contentType = headers.get('content-type')
	const primaryType = (contentType?.value ?? '').toLowerCase()
	if (MIME_ENCLOSED_TYPES.includes(primaryType)) {
		const encoding = (headers.get('content-transfer-encoding')?.value ?? '').toLowerCase()
		// An identity encoding parses the view itself, so the enclosed parts stay views over the input.
		const decoded =
			encoding === 'base64' || encoding === 'quoted-printable'
				? decodeMIMEEncoding(body, encoding)
				: body
		return { headers, body, parts: decoded.length === 0 ? [] : [parseMIMEPart(decoded, depth + 1)] }
	}
	const boundary = contentType?.params.get('boundary') ?? ''
	if (!primaryType.startsWith('multipart/') || boundary === '') return { headers, body, parts: [] }

	const delimiter = new TextEncoder().encode(`--${boundary}`)
	const delimiters: Array<{
		readonly start: number
		readonly end: number
		readonly close: boolean
	}> = []
	for (let line = 0; line < body.length; line = body.indexOf(0x0a, line) + 1 || body.length) {
		if (!delimiter.every((value, offset) => body[line + offset] === value)) continue
		const close =
			body[line + delimiter.length] === 0x2d && body[line + delimiter.length + 1] === 0x2d
		const after = line + delimiter.length + (close ? 2 : 0)
		const run = body.subarray(after).findIndex((code) => code !== 0x20 && code !== 0x09)
		const end = run === -1 ? body.length : after + run
		const lineEnd =
			end === body.length
				? 0
				: body[end] === 0x0a
					? 1
					: body[end] === 0x0d && body[end + 1] === 0x0a
						? 2
						: -1
		if (lineEnd === -1) continue
		const start = line === 0 ? 0 : body[line - 2] === 0x0d ? line - 2 : line - 1
		delimiters.push({ start, end: end + lineEnd, close })
		if (close) break
	}
	const parts = delimiters.flatMap((entry, index) => {
		if (entry.close) return []
		const content = body.subarray(entry.end, delimiters[index + 1]?.start ?? body.length)
		return content.length === 0 ? [] : [parseMIMEPart(content, depth + 1)]
	})

	return { headers, body, parts }
}
