import type { EmailChain, MIMEPart } from './types.js'
import { isUTF8 } from '@orkestrel/codec'
import { attempt, isSafeInteger, isString } from '@orkestrel/contract'
import { decodeEntities, lowercaseASCII, sanitizeURL } from '@orkestrel/html'
import { MSGError } from './errors.js'
import {
	EML_MAX_BYTES,
	MIME_ENCLOSED_TYPES,
	MIME_MAX_DEPTH,
	MIME_MAX_HEADER_BYTES,
	MSG_FILE_HEADER,
} from './constants.js'
import {
	collectMessages,
	decodeMIMEEncoding,
	decodePercentEncoding,
	decodeText,
	extractAddresses,
	extractMIMEHeaders,
	inferCharset,
	removeComments,
	scanDelimiters,
} from './helpers.js'

// === Content-ID Parsers

/**
 * Parses the `Content-ID` a `cid:` URL names (RFC 2392), answering `undefined` for any other
 * value.
 *
 * @remarks
 * The value passes through `sanitizeURL` from `@orkestrel/html` with `cid` as the one allowed
 * scheme and then `decodeEntities` from `@orkestrel/html`, so `c&#105;d:` and ` cid:` read as
 * `cid:`. The scheme matches in any ASCII case. The text after
 * `cid:` is percent-decoded through {@link decodePercentEncoding} and its bytes decode as UTF-8.
 * A relative URL, another scheme, an empty id, and an id whose bytes are not strict UTF-8 answer
 * `undefined`.
 *
 * @param value - A URL, such as an `img` element's `src` value
 * @returns The id, compared exactly against `EmailAttachment.id`, or `undefined`
 * @throws {@link MSGError} with code `RANGE` when the id's percent-decoded bytes are strict UTF-8
 * and number at least `HOST_MAX_STRING_LENGTH`, before the host decoder runs
 *
 * @example
 * ```ts
 * parseContentId('cid:logo%40example.test') // 'logo@example.test'
 * parseContentId('https://example.test/logo.png') // undefined
 * ```
 */
export function parseContentId(value: string): string | undefined {
	const url = sanitizeURL(value, ['cid'])
	if (url === '') return undefined
	const decoded = decodeEntities(url)
	if (lowercaseASCII(decoded.slice(0, 4)) !== 'cid:' || decoded.length === 4) return undefined
	const bytes = decodePercentEncoding(decoded.slice(4))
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
 * `bytes` holds more than {@link EML_MAX_BYTES} bytes or a part's header block, this part's or an
 * enclosed one's, holds more than {@link MIME_MAX_HEADER_BYTES} bytes, before the block decodes, and
 * with code `CYCLE` when nesting exceeds {@link MIME_MAX_DEPTH}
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
	if (header.length > MIME_MAX_HEADER_BYTES) {
		throw new MSGError('RANGE', 'MIME part header block exceeds the maximum byte length', {
			byteLength: header.length,
			max: MIME_MAX_HEADER_BYTES,
		})
	}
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

	const delimiters = scanDelimiters(body, boundary)
	const parts = delimiters.flatMap((entry, index) => {
		if (entry.final) return []
		const content = body.subarray(entry.end, delimiters[index + 1]?.start ?? body.length)
		return content.length === 0 ? [] : [parseMIMEPart(content, depth + 1)]
	})

	return { headers, body, parts }
}

/**
 * Parses RFC 5322 / MIME text or bytes into an {@link EmailChain}, answering `undefined` when the
 * input is not a recognized email and never throwing.
 *
 * @remarks
 * Rejects empty input, inputs past {@link EML_MAX_BYTES}, inputs opening with the CFB magic header,
 * header blocks that are empty, past {@link MIME_MAX_HEADER_BYTES}, or carry NUL bytes, non-RFC
 * 5322 header lines, header-only YAML list lines, and inputs with fewer than two distinct canonical
 * email headers or without an email structural proof (a valid `addr-spec` in an address header, a
 * bracketed `Message-ID`, or both `MIME-Version: 1.0` and a typed `Content-Type`).
 *
 * @param input - Raw email text or bytes
 * @returns Parsed `EmailChain` with format `'eml'`, or `undefined`
 *
 * @example
 * ```ts
 * parseEML('From: alice@example.test\r\nSubject: Hi\r\n\r\nBody')?.format // 'eml'
 * parseEML('GET / HTTP/1.1\r\nHost: example.test\r\n\r\n') // undefined
 * ```
 */
export function parseEML(input: string | Uint8Array): EmailChain | undefined {
	const parsed = attempt((): EmailChain | undefined => {
		const bytes = isString(input) ? new TextEncoder().encode(input) : input
		if (!isString(input)) bytes.at(0)
		const byteLength = isString(input)
			? bytes.byteLength
			: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).byteLength
		if (byteLength === 0 || byteLength > EML_MAX_BYTES) return undefined
		if (
			bytes.byteLength >= MSG_FILE_HEADER.length &&
			MSG_FILE_HEADER.every((byte, index) => bytes[index] === byte)
		) {
			return undefined
		}

		let blank = bytes.length
		for (let line = 0; line < bytes.length; line = bytes.indexOf(0x0a, line) + 1 || bytes.length) {
			if (bytes[line] === 0x0a || (bytes[line] === 0x0d && bytes[line + 1] === 0x0a)) {
				blank = line
				break
			}
		}
		if (blank === 0 || blank > MIME_MAX_HEADER_BYTES) return undefined
		const headerBytes = bytes.subarray(0, blank)
		if (headerBytes.includes(0x00)) return undefined

		const headerText = decodeText(headerBytes, inferCharset(headerBytes))
		if (headerText === undefined) return undefined
		const normalizedHeaderText = headerText.replace(/\r?\n$/u, '')
		const lines = normalizedHeaderText.split(/\r?\n/u)
		const hasBlankLine = blank < bytes.length
		const firstLine = lines[0]
		if (firstLine === undefined || /^[ \t]/u.test(firstLine)) return undefined

		for (const [index, line] of lines.entries()) {
			if (index > 0 && /^[ \t]+\S/u.test(line)) {
				if (!hasBlankLine && /^[ \t]+-\s/u.test(line)) return undefined
				continue
			}
			if (!/^([!#$%&'*+\-.^_`|~0-9A-Za-z]+):(.*)$/u.test(line)) return undefined
		}

		const headers = extractMIMEHeaders(normalizedHeaderText)
		const canonicalHeaders = new Set([
			'from',
			'to',
			'cc',
			'bcc',
			'subject',
			'date',
			'message-id',
			'reply-to',
			'in-reply-to',
			'references',
			'return-path',
			'delivered-to',
			'received',
			'mime-version',
			'content-type',
			'content-transfer-encoding',
			'content-disposition',
			'sender',
			'resent-from',
			'resent-date',
			'resent-to',
			'dkim-signature',
			'authentication-results',
			'list-id',
		])
		const canonicalCount = Array.from(headers.keys()).filter((name) =>
			canonicalHeaders.has(name),
		).length
		if (canonicalCount < 2) return undefined

		const addressPattern = /^[^\s<>@,;:"()[\]]+@[^\s<>@,;:"()[\]]+\.[^\s<>@,;:"()[\]]+$/u
		const addressHeaders = [
			'from',
			'to',
			'cc',
			'bcc',
			'reply-to',
			'sender',
			'return-path',
			'delivered-to',
		]
		const hasAddressProof = addressHeaders.some((name) => {
			const value = headers.get(name)?.value
			if (value === undefined) return false
			return extractAddresses(value).some((entry) => {
				const open = entry.lastIndexOf('<')
				const address = open !== -1 && entry.endsWith('>') ? entry.slice(open + 1, -1) : entry
				return addressPattern.test(address)
			})
		})
		const messageId = headers.get('message-id')?.value
		const hasMessageIdProof = messageId !== undefined && /<[^<>\s@]+@[^<>\s@]+>/u.test(messageId)
		const mimeVersion = headers.get('mime-version')?.value
		const contentType = headers.get('content-type')?.value
		const hasMimeProof =
			mimeVersion !== undefined &&
			removeComments(mimeVersion).trim() === '1.0' &&
			contentType !== undefined &&
			/^(?:text|multipart|application|image|audio|video|message|font|model)\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u.test(
				contentType.toLowerCase(),
			)
		if (!hasAddressProof && !hasMessageIdProof && !hasMimeProof) return undefined

		const root = parseMIMEPart(bytes)
		return { format: 'eml', messages: collectMessages(root) }
	})
	return parsed.success ? parsed.value : undefined
}
