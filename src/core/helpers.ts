import type { HTMLDocument } from '@orkestrel/html'
import type {
	EmailAttachment,
	EmailFormat,
	EmailMessage,
	MIMEDelimiter,
	MIMEHeader,
	MIMEPart,
	RTFFrame,
} from './types.js'
import { isUTF8 } from '@orkestrel/codec'
import { attempt, isSafeInteger } from '@orkestrel/contract'
import {
	findAttribute,
	lowercaseASCII,
	parseDocument,
	pruneDocument,
	walkNodes,
} from '@orkestrel/html'
import { MSGError } from './errors.js'
import { parseContentId, parseEML } from './parsers.js'
import {
	EML_EXTENSIONS,
	EML_MIME_TYPES,
	FALLBACK_ATTACHMENT_NAME,
	FALLBACK_CHARSET,
	HOST_MAX_STRING_LENGTH,
	HOST_MAX_UTF16_BYTES,
	HTML_MAX_LENGTH,
	HTML_MAX_OPENERS,
	MIME_BASE64_VALUES,
	MIME_ENCLOSED_TYPES,
	MIME_EXTENSIONS,
	MIME_MAX_HEADER_BYTES,
	MIME_PARAMETER_HEADERS,
	MIME_WORD_PARAMETERS,
	MSG_BURNER_NAME_MAX,
	MSG_CATEGORY_DIRECTORY,
	MSG_CATEGORY_DOCUMENT,
	MSG_CATEGORY_ROOT,
	MSG_CODEPAGES,
	MSG_DIRECTORY_ENTRY_SIZE,
	MSG_END_OF_CHAIN,
	MSG_EXTENSIONS,
	MSG_FILE_HEADER,
	MSG_HEADER_BAT_COUNT_OFFSET,
	MSG_HEADER_BAT_START_OFFSET,
	MSG_HEADER_PROPERTY_START_OFFSET,
	MSG_HEADER_XBAT_COUNT_OFFSET,
	MSG_HEADER_XBAT_START_OFFSET,
	MSG_L_BIG_BLOCK_MARK,
	MSG_L_BIG_BLOCK_SIZE,
	MSG_MIME_TYPES,
	MSG_PREFIX_NAMEID,
	MSG_PROP_CATEGORY_OFFSET,
	MSG_PROP_NAME_SIZE_OFFSET,
	MSG_S_BIG_BLOCK_MARK,
	MSG_SECTOR_SIZE,
	MSG_UNUSED_BLOCK,
	RTF_COMPRESSED_MAGIC,
	RTF_CRC_TABLE,
	RTF_DICTIONARY,
	RTF_MAX_BYTES,
	RTF_MAX_DEPTH,
	RTF_UNCOMPRESSED_MAGIC,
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
 * @throws {@link MSGError} with code `RANGE` when `charCount` code units span at least
 * {@link HOST_MAX_UTF16_BYTES} bytes, before the host decoder runs, and with code `MALFORMED` when
 * `charCount` is not a non-negative safe integer or the requested range exceeds the view's bounds
 */
export function readUTF16String(view: DataView, offset: number, charCount: number): string {
	if (isSafeInteger(charCount) && charCount * 2 >= HOST_MAX_UTF16_BYTES) {
		throw new MSGError('RANGE', 'UTF-16 string reaches the byte length the host decoder refuses', {
			byteLength: charCount * 2,
			limit: HOST_MAX_UTF16_BYTES,
		})
	}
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
 * Checks whether bytes form a Compound File Binary holding Outlook MAPI storage or stream entries,
 * and never throws.
 *
 * @remarks
 * Verifies the 8-byte CFB header signature, the sector shift (`MSG_S_BIG_BLOCK_MARK` or
 * `MSG_L_BIG_BLOCK_MARK`), the FAT and DIFAT bounds, and the directory sector chain starting at
 * `propertyStart`, then requires a root directory entry and at least one MAPI storage or stream
 * (`__properties_version1.0`, `__nameid_version1.0`, or `__substg1.0_XXXXXXXX`). Non-MAPI OLE2
 * compound files, root-only CFB outputs, truncated headers, cyclic chains, and detached or resized
 * buffers answer `false`.
 *
 * @param bytes - Bytes to inspect
 * @returns True if `bytes` is a MAPI `.msg` compound file; false otherwise
 *
 * @example
 * ```ts
 * matchesMSG(new Uint8Array(8)) // false
 * ```
 */
export function matchesMSG(bytes: Uint8Array): boolean {
	const result = attempt(() => {
		bytes.at(0)
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
		if (view.byteLength < MSG_SECTOR_SIZE) return false
		if (!MSG_FILE_HEADER.every((byte, index) => view.getUint8(index) === byte)) return false

		const sectorMark = view.getUint8(30)
		if (sectorMark !== MSG_S_BIG_BLOCK_MARK && sectorMark !== MSG_L_BIG_BLOCK_MARK) return false
		const bigBlockSize =
			sectorMark === MSG_L_BIG_BLOCK_MARK ? MSG_L_BIG_BLOCK_SIZE : MSG_SECTOR_SIZE
		const bigBlockLength = bigBlockSize / 4
		const xBlockLength = bigBlockLength - 1
		const totalSectors = Math.ceil(view.byteLength / MSG_SECTOR_SIZE)

		const batCount = view.getInt32(MSG_HEADER_BAT_COUNT_OFFSET, true)
		const propertyStart = view.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true)
		const xbatStart = view.getInt32(MSG_HEADER_XBAT_START_OFFSET, true)
		const xbatCount = view.getInt32(MSG_HEADER_XBAT_COUNT_OFFSET, true)

		if (
			batCount < 0 ||
			batCount > totalSectors ||
			propertyStart < 0 ||
			propertyStart > totalSectors ||
			xbatCount < 0 ||
			xbatCount > totalSectors
		) {
			return false
		}
		if (xbatCount > 0 && (xbatStart < 0 || xbatStart >= totalSectors)) return false

		const headerBatMax = (MSG_SECTOR_SIZE - MSG_HEADER_BAT_START_OFFSET) / 4
		const headerBatCount = Math.min(batCount, headerBatMax)
		const headerBat = Array.from({ length: headerBatCount }, (_, index) =>
			view.getInt32(MSG_HEADER_BAT_START_OFFSET + index * 4, true),
		)

		const xbatSteps: Array<{ readonly next: number; readonly sectors: readonly number[] }> = []
		const xbatVisited = new Set<number>()
		while (xbatSteps.length < xbatCount) {
			const i = xbatSteps.length
			const nextSector = xbatSteps.at(-1)?.next ?? xbatStart
			if (
				nextSector < 0 ||
				nextSector >= totalSectors ||
				xbatVisited.has(nextSector) ||
				xbatVisited.size >= totalSectors
			) {
				return false
			}
			xbatVisited.add(nextSector)
			const blockOffset = (nextSector + 1) * bigBlockSize
			if (blockOffset < 0 || blockOffset + bigBlockSize > view.byteLength) return false
			const remaining = Math.max(0, batCount - headerBatCount - i * xBlockLength)
			const toProcess = Math.min(remaining, xBlockLength)
			const sectors: number[] = []
			for (let j = 0; j < toProcess; j++) {
				const sector = view.getInt32(blockOffset + j * 4, true)
				if (sector === MSG_UNUSED_BLOCK || sector === MSG_END_OF_CHAIN) break
				sectors.push(sector)
			}
			const next = view.getInt32(blockOffset + xBlockLength * 4, true)
			xbatSteps.push({ next, sectors })
			if (next === MSG_UNUSED_BLOCK || next === MSG_END_OF_CHAIN) break
		}
		const bat = [...headerBat, ...xbatSteps.flatMap((step) => step.sectors)]

		const dirVisited = new Set<number>()
		const dirSteps: Array<{
			readonly next: number
			readonly entries: ReadonlyArray<{ readonly category: number; readonly name: string }>
		}> = []
		while (true) {
			const currentSector = dirSteps.at(-1)?.next ?? propertyStart
			if (currentSector === MSG_END_OF_CHAIN) break
			if (
				currentSector < 0 ||
				currentSector >= totalSectors ||
				dirVisited.has(currentSector) ||
				dirVisited.size >= totalSectors
			) {
				return false
			}
			dirVisited.add(currentSector)
			const start = (currentSector + 1) * bigBlockSize
			const entryCount = bigBlockSize / MSG_DIRECTORY_ENTRY_SIZE
			const entries: Array<{ readonly category: number; readonly name: string }> = []
			for (let i = 0; i < entryCount; i++) {
				const offset = start + i * MSG_DIRECTORY_ENTRY_SIZE
				if (offset < 0 || offset + MSG_DIRECTORY_ENTRY_SIZE > view.byteLength) break
				const category = view.getUint8(offset + MSG_PROP_CATEGORY_OFFSET)
				if (
					category === MSG_CATEGORY_ROOT ||
					category === MSG_CATEGORY_DIRECTORY ||
					category === MSG_CATEGORY_DOCUMENT
				) {
					const nameBytes = view.getUint16(offset + MSG_PROP_NAME_SIZE_OFFSET, true)
					const charCount =
						nameBytes < 2 ? 0 : Math.min(Math.floor(nameBytes / 2) - 1, MSG_BURNER_NAME_MAX)
					const name =
						charCount === 0 ? '' : truncateAtNull(readUTF16String(view, offset, charCount))
					entries.push({ category, name })
				} else {
					entries.push({ category, name: '' })
				}
			}
			const fatBlock = Math.floor(currentSector / bigBlockLength)
			const fatIndex = currentSector % bigBlockLength
			const fatSector = bat[fatBlock]
			if (fatSector === undefined) {
				dirSteps.push({ next: MSG_END_OF_CHAIN, entries })
				break
			}
			if (fatSector < 0 || fatSector >= totalSectors) return false
			const fatOffset = (fatSector + 1) * bigBlockSize + 4 * fatIndex
			if (fatOffset < 0 || fatOffset + 4 > view.byteLength) return false
			dirSteps.push({ next: view.getInt32(fatOffset, true), entries })
		}

		const allEntries = dirSteps.flatMap((step) => step.entries)
		const hasRoot = allEntries[0]?.category === MSG_CATEGORY_ROOT
		if (!hasRoot) return false
		return allEntries.some(
			(entry) =>
				(entry.category === MSG_CATEGORY_DIRECTORY || entry.category === MSG_CATEGORY_DOCUMENT) &&
				(entry.name === '__properties_version1.0' ||
					entry.name === MSG_PREFIX_NAMEID ||
					/^__substg1\.0_[0-9A-Fa-f]{8}$/.test(entry.name)),
		)
	})
	return result.success && result.value
}

/**
 * Checks whether text or bytes parse as an RFC 5322 / MIME `.eml` message, and never throws.
 *
 * @param input - Raw text or bytes to inspect
 * @returns True if `input` parses through `parseEML`; false otherwise
 *
 * @example
 * ```ts
 * matchesEML('From: alice@example.test\r\nSubject: Hi\r\n\r\nBody') // true
 * ```
 */
export function matchesEML(input: string | Uint8Array): boolean {
	return parseEML(input) !== undefined
}

// === RTF and Codepages

/**
 * Resolves the WHATWG Encoding Standard label a Windows codepage decodes under: its
 * {@link MSG_CODEPAGES} label when the host's `TextDecoder` supports that label, and
 * {@link FALLBACK_CHARSET} for an absent, unmapped, or unsupported codepage.
 *
 * @param codepage - A Windows codepage number, such as a `PidTagInternetCodepage` value
 * @returns A label the host decodes under
 *
 * @example
 * ```ts
 * resolveCodepage(1251) // 'windows-1251'
 * resolveCodepage(undefined) // 'windows-1252'
 * ```
 */
export function resolveCodepage(codepage: number | undefined): string {
	const label = codepage === undefined ? undefined : MSG_CODEPAGES[codepage]
	return label !== undefined && supportsEncoding(label) ? label : FALLBACK_CHARSET
}

/**
 * Resolves the Windows codepage the text of an RTF font with a `\fcharsetN` charset decodes in,
 * answering the document's default codepage for the default charset (`1`) and for every charset
 * no Windows codepage serves.
 *
 * @param charset - The font's `\fcharset` parameter, such as `204` for Cyrillic
 * @param codepage - The document's default codepage, the `\ansicpg` parameter
 * @returns The Windows codepage the font's text decodes in
 *
 * @example
 * ```ts
 * resolveCharset(204, 1252) // 1251
 * resolveCharset(1, 932) // 932
 * ```
 */
export function resolveCharset(charset: number, codepage: number): number {
	switch (charset) {
		case 0:
			return 1252
		case 77:
			return 10000
		case 128:
			return 932
		case 129:
			return 949
		case 134:
			return 936
		case 136:
			return 950
		case 161:
			return 1253
		case 162:
			return 1254
		case 163:
			return 1258
		case 177:
			return 1255
		case 178:
			return 1256
		case 186:
			return 1257
		case 204:
			return 1251
		case 222:
			return 874
		case 238:
			return 1250
		default:
			return codepage
	}
}

/**
 * Decompresses a `PidTagRtfCompressed` body into its RTF bytes as MS-OXRTFCP reads it, answering
 * `undefined` for a body that is not well formed or whose `RAWSIZE` passes {@link RTF_MAX_BYTES},
 * and never throws.
 *
 * @remarks
 * A `MELA` body passes the first `RAWSIZE` bytes of its content through as a copy. An `LZFu` body
 * decompresses through the 4096-byte dictionary {@link RTF_DICTIONARY} preloads. The answer is
 * `undefined` for a header shorter than 16 bytes, an unknown `COMPTYPE`, a `COMPSIZE` beyond the
 * input, a `RAWSIZE` past {@link RTF_MAX_BYTES}, which is refused before any output is allocated,
 * a `RAWSIZE` above the most the content can expand to (the content length for `MELA`, and
 * eight bytes per content byte for `LZFu`), an `LZFu` CRC mismatch, output past `RAWSIZE`, and
 * content that ends before the end reference or short of `RAWSIZE`.
 *
 * @param bytes - The compressed RTF body, its 16-byte header included
 * @returns The `RAWSIZE` decompressed bytes, or `undefined`
 *
 * @example
 * ```ts
 * const header = [0x0e, 0, 0, 0, 0x02, 0, 0, 0, 0x4d, 0x45, 0x4c, 0x41, 0, 0, 0, 0]
 * decompressRTF(Uint8Array.from([...header, 0x7b, 0x7d])) // Uint8Array [123, 125]
 * ```
 */
export function decompressRTF(bytes: Uint8Array): Uint8Array | undefined {
	if (bytes.length < 16) return undefined
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	const end = view.getUint32(0, true) + 4
	const raw = view.getUint32(4, true)
	const magic = view.getUint32(8, true)
	if (end > bytes.length || raw > RTF_MAX_BYTES) return undefined
	if (magic === RTF_UNCOMPRESSED_MAGIC) {
		return raw > end - 16 ? undefined : new Uint8Array(bytes.subarray(16, 16 + raw))
	}
	if (magic !== RTF_COMPRESSED_MAGIC || raw > (end - 16) * 8) return undefined
	const output = new Uint8Array(raw)
	let crc = 0
	let control = 0
	let bit = 8
	let high = 0
	let phase: 'token' | 'reference' | 'end' = 'token'
	let written = 0
	for (let index = 16; index < end; index++) {
		const byte = bytes[index] ?? 0
		crc = ((RTF_CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)) >>> 0
		if (phase === 'end') continue
		if (phase === 'reference') {
			const offset = (high << 4) | (byte >>> 4)
			const position = (RTF_DICTIONARY.length + written) % 4096
			const length = (byte & 0x0f) + 2
			// The ring slot a reference reads last took the output byte this many positions back.
			const distance = (position - offset + 4096) % 4096
			phase = offset === position ? 'end' : 'token'
			bit++
			if (offset === position) continue
			// A write past RAWSIZE is dropped, and the final length check refuses the body.
			for (let step = 0; step < length; step++) {
				const source = written + step - distance
				output[written + step] =
					source >= 0
						? (output[source] ?? 0)
						: source >= -RTF_DICTIONARY.length
							? RTF_DICTIONARY.charCodeAt(RTF_DICTIONARY.length + source)
							: 0
			}
			written += length
			continue
		}
		if (bit === 8) {
			control = byte
			bit = 0
			continue
		}
		if (((control >>> bit) & 1) === 1) {
			high = byte
			phase = 'reference'
			continue
		}
		output[written] = byte
		written++
		bit++
	}
	return crc === view.getUint32(12, true) && phase === 'end' && written === raw ? output : undefined
}

/**
 * Extracts the HTML an RTF document encapsulates as MS-OXRTFEX reads it, answering `undefined`
 * for RTF that encapsulates no HTML, is not well formed, or passes {@link RTF_MAX_BYTES} bytes,
 * and never throws.
 *
 * @remarks
 * The document encapsulates HTML when `\fromhtml1` sits among the 10 tokens (a `{` or a control
 * word) after its opening `{` and `\rtf1`. The reader copies each `\*\htmltag` group's content and
 * the text outside those groups that no `\htmlrtf` span suppresses, and skips the font table, the
 * color table, the other header destinations, and every other `\*` destination. `\par` and
 * `\line` read as CR LF and `\tab` as a tab, in a `\htmltag` group as outside one. A `\'hh` byte
 * and a literal byte decode in the `\ansicpg` codepage inside a `\htmltag` group and in the current
 * font's `\fcharset` codepage outside one, a `\uN` inserts its UTF-16 code unit and skips the
 * `\ucN` fallback characters after it, and `\{`, `\}`, and `\\` read as literal characters. The
 * answer is `undefined` for RTF longer than {@link RTF_MAX_BYTES} bytes, which is refused before
 * it is decoded, an unbalanced group, group nesting past {@link RTF_MAX_DEPTH}, and a `\'` that
 * two hex digits do not follow.
 *
 * @param rtf - The RTF bytes, such as `decompressRTF` returns
 * @returns The encapsulated HTML, or `undefined`
 *
 * @example
 * ```ts
 * const rtf = '{\\rtf1\\ansi\\fromhtml1 {\\*\\htmltag <b>}\\htmlrtf {\\b \\htmlrtf0 Hi\\htmlrtf }{\\*\\htmltag </b>}}'
 * extractRTFHTML(new TextEncoder().encode(rtf)) // '<b>Hi</b>'
 * ```
 */
export function extractRTFHTML(rtf: Uint8Array): string | undefined {
	if (rtf.length > RTF_MAX_BYTES) return undefined
	// Each byte reads as one character, so a control word's name is a slice of this text.
	const source = decodeText(rtf, 'windows-1252') ?? ''
	// The emitted bytes never outnumber the input bytes, and each run decodes in one codepage.
	const buffer = new Uint8Array(rtf.length)
	const runs: Array<{ readonly start: number; readonly codepage: number }> = []
	const fonts: Array<{ readonly font: number; readonly codepage: number }> = []
	let lexer: 'text' | 'escape' | 'word' | 'parameter' | 'hex' | 'nibble' | 'end' = 'text'
	let start = 0
	let stop = 0
	let negative = false
	let parameter = 0
	let nibble = 0
	let tokens = 0
	let html = false
	let ansi = 1252
	let destination: RTFFrame['destination'] = 'body'
	let hidden = false
	let font: number | undefined = undefined
	let uc = 1
	// A popped frame is unreferenced, so the reader holds only the frames of the open groups.
	let frame: RTFFrame | undefined = undefined
	let depth = 0
	let skip = 0
	let codepages: ReadonlyMap<number, number> | undefined = undefined
	let page: number | undefined = undefined
	let written = 0
	for (let index = 0; index < rtf.length; index++) {
		const byte = rtf[index] ?? 0
		if (lexer === 'end') continue
		const letter = (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a)
		const digit = byte >= 0x30 && byte <= 0x39
		const lower = byte | 0x20
		const value = digit ? byte - 0x30 : lower >= 0x61 && lower <= 0x66 ? lower - 0x57 : undefined
		const decoded = lexer === 'nibble' && value !== undefined ? nibble * 16 + value : byte
		const newline = byte === 0x0d || byte === 0x0a
		if (lexer === 'word' && letter) continue
		if ((lexer === 'word' && (digit || byte === 0x2d)) || (lexer === 'parameter' && digit)) {
			if (lexer === 'word') {
				stop = index
				negative = byte === 0x2d
			}
			parameter = digit ? parameter * 10 + (byte - 0x30) : parameter
			lexer = 'parameter'
			continue
		}
		if (lexer === 'hex' || lexer === 'nibble') {
			if (value === undefined) return undefined
			nibble = value
			lexer = lexer === 'hex' ? 'nibble' : 'text'
			if (lexer === 'nibble') continue
		}
		if (lexer === 'word' || lexer === 'parameter' || (lexer === 'escape' && newline)) {
			// A backslash before a line end reads as `\par`.
			const name = lexer === 'escape' ? 'par' : source.slice(start, lexer === 'word' ? index : stop)
			const number = lexer === 'parameter' ? (negative ? -parameter : parameter) : undefined
			const visible = skip === 0 && (destination === 'tag' || (destination === 'body' && !hidden))
			// The unit's two bytes keep its low 16 bits, so a negative N reads as N + 65536.
			const unit = name === 'u' ? number : undefined
			const count = !visible
				? 0
				: unit !== undefined || name === 'par' || name === 'line'
					? 2
					: name === 'tab'
						? 1
						: 0
			// A code unit decodes as UTF-16LE (1200); CR, LF, and TAB read alike in windows-1252.
			const codepage = unit !== undefined ? 1200 : 1252
			lexer = 'text'
			tokens++
			if (!html && name === 'fromhtml' && number === 1) html = true
			else if (!html && (name === 'fromtext' || tokens >= 12)) return undefined
			if (count > 0 && codepage !== page) {
				runs.push({ start: written, codepage })
				page = codepage
			}
			if (count > 0)
				buffer[written] = unit === undefined ? (name === 'tab' ? 0x09 : 0x0d) : unit & 0xff
			if (count > 1) buffer[written + 1] = unit === undefined ? 0x0a : unit >>> 8
			written += count
			if (skip > 0) skip--
			else if (destination === 'pending') destination = name === 'htmltag' ? 'tag' : 'skip'
			else if (destination !== 'skip') {
				switch (name) {
					case 'ansicpg':
						if (destination === 'body' && number !== undefined) ansi = number
						break
					case 'deff':
					case 'f':
						if (destination !== 'tag' && number !== undefined) font = number
						break
					case 'fcharset':
						if (destination === 'fonts' && font !== undefined && number !== undefined) {
							fonts.push({ font, codepage: resolveCharset(number, ansi) })
						}
						break
					case 'fonttbl':
						if (destination === 'body') destination = codepages === undefined ? 'fonts' : 'skip'
						break
					case 'colortbl':
					case 'stylesheet':
					case 'info':
					case 'filetbl':
					case 'listtable':
					case 'listoverridetable':
					case 'revtbl':
					case 'rsidtbl':
					case 'generator':
					case 'xmlnstbl':
					case 'pict':
					case 'object':
						if (destination === 'body') destination = 'skip'
						break
					case 'htmlrtf':
						if (destination === 'body') hidden = number !== 0
						break
					case 'uc':
						uc = Math.max(0, number ?? 1)
						break
					case 'u':
						if (number !== undefined) skip = uc
						break
				}
			}
			if (byte === 0x20 || newline) continue
		}
		const literal = lexer === 'escape' && (byte === 0x5c || byte === 0x7b || byte === 0x7d)
		if (lexer === 'escape' && !literal) {
			if (letter) {
				start = index
				parameter = 0
				lexer = 'word'
				continue
			}
			lexer = byte === 0x27 ? 'hex' : 'text'
			if (byte === 0x27) continue
			if (skip > 0) skip--
			else if (byte === 0x2a && (destination === 'body' || destination === 'fonts')) {
				destination = 'pending'
			}
			continue
		}
		lexer = 'text'
		if (!literal && byte === 0x5c) {
			lexer = 'escape'
			continue
		}
		if (!literal && byte === 0x7b) {
			tokens++
			if ((!html && tokens >= 12) || depth === RTF_MAX_DEPTH) return undefined
			frame = { destination, hidden, font, uc, parent: frame }
			depth++
			skip = 0
			continue
		}
		if (!literal && byte === 0x7d) {
			if (frame === undefined) return undefined
			if (destination === 'fonts' && frame.destination !== 'fonts') {
				codepages = new Map(fonts.map((entry) => [entry.font, entry.codepage]))
			}
			destination = frame.destination
			hidden = frame.hidden
			font = frame.font
			uc = frame.uc
			frame = frame.parent
			depth--
			skip = 0
			lexer = depth === 0 ? 'end' : 'text'
			continue
		}
		if (!literal && newline) continue
		if (skip > 0) {
			skip--
			continue
		}
		if (destination !== 'tag' && (destination !== 'body' || hidden)) continue
		const codepage =
			destination === 'tag'
				? ansi
				: ((font === undefined ? undefined : codepages?.get(font)) ?? ansi)
		if (codepage !== page) {
			runs.push({ start: written, codepage })
			page = codepage
		}
		buffer[written] = decoded
		written++
	}
	if (lexer !== 'end' || !html) return undefined
	const end = written
	return runs
		.map(
			(run, index) =>
				decodeText(
					buffer.subarray(run.start, runs[index + 1]?.start ?? end),
					resolveCodepage(run.codepage),
				) ?? '',
		)
		.join('')
}

// === MSGBurner Helpers

/**
 * Rounds a value up to the nearest multiple of a boundary, which must be a power of 2.
 *
 * @remarks
 * Division by a power of 2 is exact, so the result is the exact multiple for every safe integer
 * value, past 2^31 included.
 *
 * @param value - Number to round
 * @param boundary - Must be a power of 2
 * @returns Rounded value
 */
export function roundUpToMultiple(value: number, boundary: number): number {
	return Math.ceil(value / boundary) * boundary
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
 * Computes the byte length of an embedded message's property stream in its standalone burn: the
 * stream with its 24-byte header widened to the top-level 32 bytes, plus one 16-byte
 * `PidTagMessageCodepage` entry when a codepage is appended.
 *
 * @remarks
 * A stream shorter than its 24-byte header counts as the whole header, which the burn zero-fills.
 *
 * @param size - The property stream's byte length in the parsed file
 * @param codepage - The codepage the burn appends, or `undefined` when it appends none
 * @returns The byte length the standalone burn writes for the stream
 *
 * @example
 * ```ts
 * computePaddedLength(40, undefined) // 48
 * computePaddedLength(40, 1252) // 64
 * computePaddedLength(0, undefined) // 32
 * ```
 */
export function computePaddedLength(size: number, codepage: number | undefined): number {
	return Math.max(size, 24) + (codepage === undefined ? 8 : 24)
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
 * @throws {@link MSGError} with code `RANGE` when `bytes` holds at least
 * {@link HOST_MAX_STRING_LENGTH} bytes, or at least {@link HOST_MAX_UTF16_BYTES} bytes under a
 * label that names `utf-16le` or `utf-16be`, before the host decoder runs
 *
 * @example
 * ```ts
 * decodeText(new Uint8Array([0x93, 0x41, 0x94]), 'windows-1252') // '“A”'
 * decodeText(new Uint8Array([0x41]), 'x-unknown') // undefined
 * ```
 */
export function decodeText(bytes: Uint8Array, label: string): string | undefined {
	if (bytes.length >= HOST_MAX_STRING_LENGTH) {
		throw new MSGError('RANGE', 'Text bytes reach the host string length limit', {
			byteLength: bytes.length,
			limit: HOST_MAX_STRING_LENGTH,
		})
	}
	const decoder = attempt(() => new TextDecoder(label))
	if (!decoder.success) return undefined
	// the decoder's `encoding` names the canonical encoding of every label alias, such as `unicode`
	if (
		bytes.length >= HOST_MAX_UTF16_BYTES &&
		(decoder.value.encoding === 'utf-16le' || decoder.value.encoding === 'utf-16be')
	) {
		throw new MSGError(
			'RANGE',
			'Text bytes reach the byte length the host UTF-16 decoder refuses',
			{
				byteLength: bytes.length,
				limit: HOST_MAX_UTF16_BYTES,
			},
		)
	}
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
 * One pass reads each byte's value from {@link MIME_BASE64_VALUES} and skips a byte outside the
 * alphabet. Decoding stops at the first `=`, a lone trailing character carries less than one byte
 * and is dropped, and unused trailing bits are discarded, so line-wrapped text, missing padding,
 * and a non-zero trailing bit all decode. `decodeBase64` from `@orkestrel/codec` refuses each of
 * those inputs.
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
	const decoded = new Uint8Array(Math.floor((bytes.length * 3) / 4))
	let written = 0
	let group = 0
	let count = 0
	for (let index = 0; index < bytes.length; index++) {
		const byte = bytes[index] ?? 0
		if (byte === 0x3d) break
		const value = MIME_BASE64_VALUES.charCodeAt(byte)
		if (value === 64) continue
		group = (group << 6) | value
		count++
		if (count === 4) {
			decoded[written] = group >> 16
			decoded[written + 1] = group >> 8
			decoded[written + 2] = group
			written += 3
			group = 0
			count = 0
		}
	}
	if (count >= 2) decoded[written] = count === 2 ? group >> 4 : group >> 10
	if (count === 3) decoded[written + 1] = group >> 2
	return decoded.slice(0, written + (count === 3 ? 2 : count === 2 ? 1 : 0))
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
 * Scans a multipart body for its RFC 2046 § 5.1.1 delimiter lines, in document order, stopping
 * after the close delimiter.
 *
 * @remarks
 * A delimiter line starts with `--` and the boundary, optionally followed by `--` for the close
 * delimiter, then transport padding and a line end, CRLF or bare LF, or the body's end. A line that
 * extends the boundary is no delimiter. An empty `boundary` finds none, and neither does a
 * `boundary` that holds a line feed, because no single line can carry it. The scan reads each line
 * once.
 *
 * @param body - The multipart body bytes, after the container's header block
 * @param boundary - The container's `boundary` parameter
 * @returns The delimiter records in ascending order, each ending where the next content begins
 * @throws {@link MSGError} with code `RANGE` and context `{ length, max }` when `boundary` holds
 * more than {@link MIME_MAX_HEADER_BYTES} code units, before any other work
 *
 * @example
 * ```ts
 * scanDelimiters(new TextEncoder().encode('--b1\r\nA\r\n--b1--'), 'b1')
 * // [{ start: 0, end: 6, final: false }, { start: 7, end: 15, final: true }]
 * ```
 */
export function scanDelimiters(body: Uint8Array, boundary: string): readonly MIMEDelimiter[] {
	requireMIMEHeaderLength(boundary)
	const delimiters: MIMEDelimiter[] = []
	if (boundary === '' || boundary.includes('\n')) return delimiters
	const delimiter = new TextEncoder().encode(`--${boundary}`)
	for (let line = 0; line < body.length; line = body.indexOf(0x0a, line) + 1 || body.length) {
		if (!delimiter.every((value, offset) => body[line + offset] === value)) continue
		const final =
			body[line + delimiter.length] === 0x2d && body[line + delimiter.length + 1] === 0x2d
		const after = line + delimiter.length + (final ? 2 : 0)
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
		delimiters.push({ start, end: end + lineEnd, final })
		if (final) break
	}
	return delimiters
}

/**
 * Refuses header text longer than the longest header block `parseMIMEPart` accepts.
 *
 * @param text - The header text, or a `boundary` parameter, to measure
 * @throws {@link MSGError} with code `RANGE` and context `{ length, max }` when `text` holds more
 * than {@link MIME_MAX_HEADER_BYTES} code units
 *
 * @example
 * ```ts
 * requireMIMEHeaderLength('Subject: Minutes') // undefined
 * requireMIMEHeaderLength('a'.repeat(MIME_MAX_HEADER_BYTES + 1)) // throws MSGError, code RANGE
 * ```
 */
export function requireMIMEHeaderLength(text: string): void {
	if (text.length > MIME_MAX_HEADER_BYTES) {
		throw new MSGError('RANGE', 'Header text exceeds the longest header block the parser reads', {
			length: text.length,
			max: MIME_MAX_HEADER_BYTES,
		})
	}
}

/**
 * Scans structured header text for the offsets of each separator character that sits outside a
 * quoted string, a comment, and an angle-bracketed address.
 *
 * @remarks
 * A backslash escapes the next character inside a quoted string or a comment, and comments nest
 * (RFC 5322 § 3.2). A separator that opens or closes one of those constructs at the top level
 * counts as outside it, so a scan for `(` and `)` reports each top-level comment's delimiters. A
 * construct that never closes runs to the end of the text, and no separator inside it is
 * reported. The scan reads each character once.
 *
 * @param text - Structured header text, such as a `Content-Type` value or an address list
 * @param separators - The characters to report, such as `';'` or `',:;'`
 * @returns The offsets of the reported characters, in ascending order
 * @throws {@link MSGError} with code `RANGE` and context `{ length, max }` when `text` holds more
 * than {@link MIME_MAX_HEADER_BYTES} code units, before any other work
 *
 * @example
 * ```ts
 * scanSeparators('a; b="c;d"; e', ';') // [1, 10]
 * ```
 */
export function scanSeparators(text: string, separators: string): readonly number[] {
	requireMIMEHeaderLength(text)
	const marks = new Uint8Array(text.length)
	let quoted = false
	let escaped = false
	let angled = false
	let depth = 0
	for (let index = 0; index < text.length; index++) {
		const character = text.charAt(index)
		const before = !quoted && !escaped && !angled && depth === 0
		if (escaped) {
			escaped = false
		} else if (quoted) {
			escaped = character === '\\'
			quoted = character !== '"'
		} else if (depth > 0) {
			escaped = character === '\\'
			depth += character === '(' ? 1 : character === ')' ? -1 : 0
		} else if (character === '"') {
			quoted = true
		} else if (character === '(') {
			depth = 1
		} else if (angled) {
			angled = character !== '>'
		} else {
			angled = character === '<'
		}
		const after = !quoted && !escaped && !angled && depth === 0
		marks[index] = (before || after) && separators.includes(character) ? 1 : 0
	}
	return Array.from(marks.keys()).filter((index) => marks[index] === 1)
}

/**
 * Removes each closed top-level comment from structured header text, reading a comment and the
 * whitespace around it as one space (RFC 5322 § 3.2.2), and trims the result.
 *
 * @remarks
 * Comments nest and can hold quoted pairs. A parenthesis inside a quoted string or an
 * angle-bracketed address is text. A comment that never closes stays in the text, so no
 * character of a malformed value is lost.
 *
 * @param text - Structured header text
 * @returns The text without its comments
 * @throws {@link MSGError} with code `RANGE` and context `{ length, max }` when `text` holds more
 * than {@link MIME_MAX_HEADER_BYTES} code units, before any other work
 *
 * @example
 * ```ts
 * removeComments('text/plain (Plain text)') // 'text/plain'
 * removeComments('John (middle) Doe') // 'John Doe'
 * ```
 */
export function removeComments(text: string): string {
	const marks = scanSeparators(text, '()')
	const cuts = marks.flatMap((offset, index) => {
		const close = marks[index + 1]
		return text.charAt(offset) === '(' && close !== undefined ? [offset, close + 1] : []
	})
	const bounds = [0, ...cuts, text.length]
	return Array.from({ length: cuts.length / 2 + 1 }, (_, index) =>
		text.slice(bounds[index * 2], bounds[index * 2 + 1]).trim(),
	)
		.filter((piece) => piece.length > 0)
		.join(' ')
}

/**
 * Unquotes each closed top-level quoted string in structured header text, removing its
 * delimiting quotes and resolving its quoted pairs (RFC 5322 § 3.2.4).
 *
 * @remarks
 * Text outside quoted strings is kept as it is. A quote inside a comment or an angle-bracketed
 * address is text. A quoted string that never closes stays in the text with its opening quote,
 * so no character of a malformed value is lost.
 *
 * @param text - Structured header text
 * @returns The text with its quoted strings unquoted
 * @throws {@link MSGError} with code `RANGE` and context `{ length, max }` when `text` holds more
 * than {@link MIME_MAX_HEADER_BYTES} code units, before any other work
 *
 * @example
 * ```ts
 * unquoteText('"Roe, Rick"') // 'Roe, Rick'
 * unquoteText('"a \\"b\\""') // 'a "b"'
 * ```
 */
export function unquoteText(text: string): string {
	const marks = scanSeparators(text, '"')
	const bounds = [-1, ...marks.slice(0, marks.length - (marks.length % 2)), text.length]
	return bounds
		.slice(1)
		.map((end, index) => {
			const piece = text.slice((bounds[index] ?? -1) + 1, end)
			return index % 2 === 1 ? piece.replace(/\\([\s\S])/g, '$1') : piece
		})
		.join('')
}

/**
 * Returns the UTF-8 bytes of a text with each `%XX` escape decoded to the byte it names, as an
 * RFC 2231 extended parameter value carries them.
 *
 * @remarks
 * The hex digits read in either case. A `%` that two hex digits do not follow stays a literal
 * `%`. A lone surrogate encodes as U+FFFD, as the host `TextEncoder` writes it, where
 * `encodeUTF8` from `@orkestrel/codec` refuses the text, so the decode never fails.
 *
 * @param text - The percent-encoded text
 * @returns The decoded bytes
 *
 * @example
 * ```ts
 * decodePercentEncoding('r%C3%A9sum%c3%a9') // the UTF-8 bytes of 'résumé'
 * decodePercentEncoding('100%') // the bytes of '100%'
 * ```
 */
export function decodePercentEncoding(text: string): Uint8Array {
	const source = new TextEncoder().encode(text)
	const decoded = new Uint8Array(source.length)
	let written = 0
	let skip = 0
	for (let index = 0; index < source.length; index++) {
		if (index < skip) continue
		const pair =
			source[index] === 0x25
				? String.fromCharCode(source[index + 1] ?? 0, source[index + 2] ?? 0)
				: ''
		const escape = /^[0-9A-Fa-f]{2}$/.test(pair)
		decoded[written] = escape ? Number.parseInt(pair, 16) : (source[index] ?? 0)
		written++
		skip = escape ? index + 3 : skip
	}
	return decoded.slice(0, written)
}

/**
 * Extracts the value and the parameters of a MIME header that carries a parameter list, such as
 * `Content-Type` or `Content-Disposition` (RFC 2045 § 5.1, RFC 2183).
 *
 * @remarks
 * The value is the text before the first top-level `;`, with its comments removed. Each later
 * segment splits at its first `=` into a lowercase name and a value with its comments removed and
 * its quoted strings unquoted; a segment with no `=` or no name is skipped. RFC 2231 parameters
 * assemble under their plain name: `name*` and the sections `name*0`, `name*1`, and onward, each
 * with an optional trailing `*`, read from section 0 in index order and stop at the first missing
 * index. A section that ends in `*` is percent-decoded, and the first one names its charset before
 * its first `'` and a language after it, which is dropped. The section bytes concatenate and
 * decode once in that charset, falling back to {@link inferCharset}, so a character split across
 * sections survives. An RFC 2231 value wins over a plain one of the same name, `name*` wins over
 * sections, the first of two
 * duplicates wins, and a plain value of a parameter {@link MIME_WORD_PARAMETERS} lists decodes its
 * RFC 2047 encoded words through {@link decodeMIMEWords}; every other plain value, `boundary` and
 * `charset` included, stays literal (RFC 2047 § 5). A malformed parameter never throws.
 *
 * @param text - The header value, without its name
 * @returns The value and its parameter map, keyed by lowercase name
 * @throws {@link MSGError} with code `RANGE` and context `{ length, max }` when `text` holds more
 * than {@link MIME_MAX_HEADER_BYTES} code units, before any other work
 *
 * @example
 * ```ts
 * const header = extractMIMEHeader("attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf")
 * header.value // 'attachment'
 * header.params.get('filename') // 'résumé.pdf'
 * ```
 */
export function extractMIMEHeader(text: string): MIMEHeader {
	const marks = scanSeparators(text, ';')
	const segments = [-1, ...marks].map((start, index) =>
		text.slice(start + 1, marks[index] ?? text.length),
	)
	const fields = segments.slice(1).flatMap((segment) => {
		const equal = segment.indexOf('=')
		const name = segment.slice(0, equal).trim().toLowerCase()
		if (equal === -1 || name === '') return []
		const extended = name.endsWith('*')
		const stem = extended ? name.slice(0, -1) : name
		const star = stem.lastIndexOf('*')
		const digits = stem.slice(star + 1)
		const indexed = star !== -1 && /^(?:0|[1-9]\d*)$/.test(digits)
		return [
			{
				base: indexed ? stem.slice(0, star) : stem,
				index: indexed ? Number(digits) : undefined,
				extended,
				text: unquoteText(removeComments(segment.slice(equal + 1))),
			},
		]
	})
	// `Map.groupBy` past the host's key limit ends the process; the `Map` constructor throws instead
	const firsts = new Map(
		fields.map((field, position) => [field.base, position] as const).toReversed(),
	)
	const ordered = fields
		.map((field) => ({ field, first: firsts.get(field.base) ?? 0 }))
		.toSorted((left, right) => left.first - right.first)
		.map((entry) => entry.field)
	const starts = ordered.flatMap((field, position) =>
		ordered[position - 1]?.base === field.base ? [] : [position],
	)
	const groups = starts.map((start, rank) =>
		ordered.slice(start, starts[rank + 1] ?? ordered.length),
	)
	const params = groups.flatMap((group) => {
		const base = group[0]?.base ?? ''
		const plain = group.find((field) => field.index === undefined && !field.extended)
		const whole = group.find((field) => field.index === undefined && field.extended)
		// Reversed, so the first of two sections with one index is the one the map keeps.
		const indexed = Array.from(
			new Map(
				group
					.flatMap((field) => (field.index === undefined ? [] : [[field.index, field] as const]))
					.toReversed(),
			),
		).sort(([left], [right]) => left - right)
		const gap = indexed.findIndex(([index], position) => index !== position)
		const sections = indexed.slice(0, gap === -1 ? indexed.length : gap).map(([, field]) => field)
		const encoded = whole === undefined ? sections : [whole]
		const worded = MIME_WORD_PARAMETERS.includes(base)
		if (encoded.length === 0) {
			if (plain === undefined) return []
			return [[base, worded ? decodeMIMEWords(plain.text) : plain.text] as const]
		}
		if (!encoded.some((field) => field.extended)) {
			const joined = encoded.map((field) => field.text).join('')
			return [[base, worded ? decodeMIMEWords(joined) : joined] as const]
		}
		const [lead] = encoded
		const head = lead?.extended === true ? lead.text : ''
		const quote = head.indexOf("'")
		const close = head.indexOf("'", quote + 1)
		const charset = quote === -1 || close === -1 ? undefined : head.slice(0, quote)
		const bytes = encoded.flatMap((field, position) => {
			const data =
				position === 0 && charset !== undefined ? field.text.slice(close + 1) : field.text
			// A plain section's `%` is a literal character, so it is escaped before the decode.
			return Array.from(decodePercentEncoding(field.extended ? data : data.replaceAll('%', '%25')))
		})
		return [[base, decodeMIMEText(Uint8Array.from(bytes), '8bit', charset)] as const]
	})
	return { value: removeComments(segments[0] ?? ''), params: new Map(params) }
}

/**
 * Extracts the fields of an RFC 5322 header block into a map keyed by lowercase name, keeping
 * the first occurrence of a repeated name.
 *
 * @remarks
 * A line opening with a space or a tab continues the field before it, and unfolding removes the
 * line break alone (RFC 5322 § 2.2.3), so a folded value keeps the whitespace that opened its
 * continuation. A line with no `:`, and a continuation with no field before it, is skipped. Each
 * value is trimmed. The names {@link MIME_PARAMETER_HEADERS} lists read through
 * {@link extractMIMEHeader}; every other field keeps its whole value and an empty parameter map.
 * The walk reads each line once.
 *
 * @param text - The header block, lines separated by CRLF or LF
 * @returns The header map
 * @throws {@link MSGError} with code `RANGE` and context `{ length, max }` when `text` holds more
 * than {@link MIME_MAX_HEADER_BYTES} code units, before any other work
 *
 * @example
 * ```ts
 * const headers = extractMIMEHeaders('Subject: Minutes; draft two\r\nContent-Type: text/plain;\r\n charset=utf-8')
 * headers.get('subject')?.value // 'Minutes; draft two'
 * headers.get('content-type')?.params.get('charset') // 'utf-8'
 * ```
 */
export function extractMIMEHeaders(text: string): ReadonlyMap<string, MIMEHeader> {
	requireMIMEHeaderLength(text)
	const fields = text
		.replace(/\r?\n(?=[ \t])/g, '')
		.split(/\r?\n/)
		.flatMap((line) => {
			const colon = line.indexOf(':')
			if (colon === -1 || line.startsWith(' ') || line.startsWith('\t')) return []
			return [[line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()] as const]
		})
	// Reversed, so each name maps to the index of its first occurrence.
	const first = new Map(fields.map(([name], index) => [name, index] as const).toReversed())
	return new Map(
		fields
			.filter(([name], index) => first.get(name) === index)
			.map(([name, value]) => [
				name,
				MIME_PARAMETER_HEADERS.includes(name)
					? extractMIMEHeader(value)
					: { value, params: new Map<string, string>() },
			]),
	)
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
 * @remarks
 * A `utf-16` charset reads as RFC 2781 § 4.3 defines it: little-endian after an `FF FE` byte order
 * mark, and big-endian otherwise, where the WHATWG label alone reads little-endian.
 *
 * @param body - The body bytes as the part carries them
 * @param encoding - The `Content-Transfer-Encoding` value, case-insensitive
 * @param charset - The part's `charset` parameter, or `undefined` when it carries none
 * @returns The decoded text, with the line endings the body carries
 * @throws {@link MSGError} with code `RANGE` when the transfer-decoded bytes number at least
 * {@link HOST_MAX_STRING_LENGTH}, or at least {@link HOST_MAX_UTF16_BYTES} under a UTF-16 label,
 * before the host decoder runs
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
	const label =
		charset?.trim().toLowerCase() === 'utf-16' && !(bytes[0] === 0xff && bytes[1] === 0xfe)
			? 'utf-16be'
			: charset
	const declared = label === undefined ? undefined : decodeText(bytes, label)
	return declared ?? decodeText(bytes, inferCharset(bytes)) ?? ''
}

/**
 * Decodes the RFC 2047 encoded words (`=?charset?B/Q?...?=`) in a header value, reading the
 * Base64 (`B`) and quoted-printable (`Q`) forms alike.
 *
 * @remarks
 * The whitespace between two adjacent encoded words is dropped (RFC 2047 § 6.2). The decoded
 * bytes of adjacent words that share a charset concatenate and decode once through
 * {@link decodeMIMEText}, so a character split across two words survives: in that charset when
 * the host supports it, and in the charset {@link inferCharset} answers otherwise. An RFC 2231
 * language suffix on the charset, such as `UTF-8*en`, is dropped.
 *
 * @param text - Header value string potentially containing encoded words
 * @returns Decoded string
 * @throws {@link MSGError} with code `RANGE` and context `{ length, max }` when `text` holds more
 * than {@link MIME_MAX_HEADER_BYTES} code units, before any other work
 *
 * @example
 * ```ts
 * decodeMIMEWords('=?UTF-8?B?SGVsbG8=?=') // 'Hello'
 * ```
 */
export function decodeMIMEWords(text: string): string {
	requireMIMEHeaderLength(text)
	const words = Array.from(text.matchAll(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g), (match) => {
		const [whole, label = '', form = '', encoded = ''] = match
		const base64 = form.toUpperCase() === 'B'
		const bytes = new TextEncoder().encode(base64 ? encoded : encoded.replaceAll('_', ' '))
		return {
			start: match.index,
			end: match.index + whole.length,
			charset: (label.split('*')[0] ?? '').toLowerCase(),
			bytes: decodeMIMEEncoding(bytes, base64 ? 'base64' : 'quoted-printable'),
		}
	})
	// Only linear whitespace between two words makes them adjacent; one pattern per word keeps the match linear.
	const adjacent = words.map(
		(word, index) =>
			index > 0 && /^[ \t\r\n]+$/.test(text.slice(words[index - 1]?.end, word.start)),
	)
	const starts = words.flatMap((word, index) =>
		adjacent[index] === true && words[index - 1]?.charset === word.charset ? [] : [index],
	)
	const pieces = starts.map((start, position) => {
		const group = words.slice(start, starts[position + 1] ?? words.length)
		const bytes = Uint8Array.from(group.flatMap((word) => Array.from(word.bytes)))
		const gap = adjacent[start] === true ? '' : text.slice(words[start - 1]?.end, group[0]?.start)
		return gap + decodeMIMEText(bytes, '8bit', group[0]?.charset)
	})
	return pieces.join('') + text.slice(words.at(-1)?.end ?? 0)
}

/**
 * Formats a display name and an email address into `"Name <email>"`, or into whichever half is
 * present.
 *
 * @param name - Display name
 * @param email - Email address
 * @returns Formatted address string
 * @throws {@link MSGError} with code `RANGE` when the trimmed name and address together would
 * format past {@link HOST_MAX_STRING_LENGTH} code units, before the string is built
 */
export function formatEmailAddress(name: string | undefined, email: string | undefined): string {
	const n = name?.trim() ?? ''
	const e = email?.trim() ?? ''
	if (n.length > 0 && e.length > 0) {
		const length = n.length + e.length + 3
		if (length > HOST_MAX_STRING_LENGTH) {
			throw new MSGError('RANGE', 'Formatted address exceeds the longest string the host builds', {
				length,
				max: HOST_MAX_STRING_LENGTH,
			})
		}
		return `${n} <${e}>`
	}
	if (n.length > 0) return n
	return e
}

/**
 * Extracts the mailboxes of an RFC 5322 address list, such as a `To` or `Cc` value, each
 * rendered through `formatEmailAddress`.
 *
 * @remarks
 * The list splits at its top-level `,`, `:`, and `;` marks (RFC 5322 § 3.4): a `:` ends a group's
 * display name, which is dropped, a `;` ends the group, and a `,` separates mailboxes. A mailbox
 * with a top-level `<` reads the text before it as the display name and the text inside the angle
 * brackets as the address, dropping an obsolete route such as `@relay:` (RFC 5322 § 4.4); a
 * mailbox without one is the address alone. Comments are removed, the display name is unquoted,
 * and its RFC 2047 encoded words decode after the split, so a comma inside a quoted name, a
 * comment, or an encoded word never splits a mailbox. An empty entry is dropped.
 *
 * @param value - The address list, such as a `To` header value
 * @returns One rendered entry per mailbox, in list order
 * @throws {@link MSGError} with code `RANGE` and context `{ length, max }` when `value` holds more
 * than {@link MIME_MAX_HEADER_BYTES} code units, before any other work
 *
 * @example
 * ```ts
 * extractAddresses('Team <team@example.test>, "Roe, Rick" <rick@example.test>')
 * // ['Team <team@example.test>', 'Roe, Rick <rick@example.test>']
 * extractAddresses('undisclosed-recipients:;') // []
 * ```
 */
export function extractAddresses(value: string): readonly string[] {
	const marks = scanSeparators(value, ',:;')
	return [-1, ...marks].flatMap((start, index) => {
		const end = marks[index] ?? value.length
		if (value.charAt(end) === ':') return []
		const mailbox = value.slice(start + 1, end)
		const angles = scanSeparators(mailbox, '<>')
		const open = angles.find((offset) => mailbox.charAt(offset) === '<')
		const close = open === undefined ? undefined : angles.find((offset) => offset > open)
		const name =
			open === undefined ? '' : decodeMIMEWords(unquoteText(removeComments(mailbox.slice(0, open))))
		const address = removeComments(open === undefined ? mailbox : mailbox.slice(open + 1, close))
		const route = address.startsWith('@') ? (scanSeparators(address, ':')[0] ?? -1) : -1
		const rendered = formatEmailAddress(name, address.slice(route + 1))
		return rendered.length === 0 ? [] : [rendered]
	})
}

/**
 * Extracts one {@link EmailMessage} by walking a parsed {@link MIMEPart} tree for its text, HTML,
 * and attachments.
 *
 * @remarks
 * The walk reads the parts in document order. A multipart part with children contributes its
 * children. A `multipart/*` part with no child contributes nothing, whatever its disposition, when
 * its body holds a delimiter line for its `boundary`, because those lines enclose no content. Any
 * other `multipart/*` part with no child whose disposition is not `attachment` reads as
 * `text/plain` body text in its `charset`: it names no `boundary` (RFC 2045 § 5.2 recommends the
 * `text/plain` default for an invalid `Content-Type`), or its body holds no delimiter line for its
 * `boundary` (a recovery of this package, which no RFC rule defines). A `text/plain` or
 * `text/html` part, or a part with no type, whose disposition is not `attachment` is body text,
 * decoded in its `charset`; the texts of one type join in order. Every other part is one attachment
 * carrying its transfer-decoded bytes, its lowercase type, and `id` when it carries a `Content-ID`,
 * without its comments, angle brackets, and surrounding whitespace. A part
 * {@link MIME_ENCLOSED_TYPES} lists is such an attachment, and the walk never descends into it,
 * because its parts belong to the enclosed message. An attachment's name is the `filename`
 * parameter, else the `name` parameter, else, for an enclosed message with a subject, that decoded
 * subject with `.eml` appended, else {@link FALLBACK_ATTACHMENT_NAME}.
 *
 * @param part - Root MIMEPart from parseMIMEPart
 * @returns Structured EmailMessage
 * @throws {@link MSGError} with code `RANGE` when a body or a header value decodes from at least
 * `HOST_MAX_STRING_LENGTH` bytes, or at least `HOST_MAX_UTF16_BYTES` bytes under a UTF-16 label, or
 * a mailbox would format past `HOST_MAX_STRING_LENGTH` code units, or the `from`, `to`, `cc`, or
 * `subject` value, an attachment's `content-id` value, or an enclosed message's `subject` value
 * holds more than `MIME_MAX_HEADER_BYTES` code units, or a `multipart/*` part with no child
 * carries a `boundary` parameter that long
 *
 * @example
 * ```ts
 * const part = parseMIMEPart(new TextEncoder().encode('Subject: Hi\r\n\r\nBody text'))
 * extractMessage(part).text // 'Body text'
 * ```
 */
export function extractMessage(part: MIMEPart): EmailMessage {
	const from = extractAddresses(part.headers.get('from')?.value ?? '').join(', ')
	const to = extractAddresses(part.headers.get('to')?.value ?? '')
	const cc = extractAddresses(part.headers.get('cc')?.value ?? '')

	const rawDate = part.headers.get('date')?.value
	const parsed = rawDate === undefined ? undefined : new Date(rawDate)
	const date = parsed === undefined || isNaN(parsed.getTime()) ? undefined : parsed

	const leaves = [part].flatMap(function scanLeaves(current: MIMEPart): readonly MIMEPart[] {
		const type = (current.headers.get('content-type')?.value ?? '').toLowerCase()
		return MIME_ENCLOSED_TYPES.includes(type) || current.parts.length === 0
			? [current]
			: current.parts.flatMap(scanLeaves)
	})
	const contents = leaves.map((leaf) => {
		const contentType = leaf.headers.get('content-type')
		const disposition = leaf.headers.get('content-disposition')
		const declared = (contentType?.value ?? '').toLowerCase()
		const mimeType = declared === '' ? 'text/plain' : declared
		const encoding = leaf.headers.get('content-transfer-encoding')?.value ?? '7bit'
		const attached = (disposition?.value ?? '').toLowerCase() === 'attachment'
		const container = mimeType.startsWith('multipart/')
		// A childless container whose body holds a delimiter line encloses no content.
		if (
			container &&
			scanDelimiters(leaf.body, contentType?.params.get('boundary') ?? '').length > 0
		) {
			return { text: '', html: '', attachments: [] }
		}
		if (!attached && (container || mimeType === 'text/plain' || mimeType === 'text/html')) {
			const text = decodeMIMEText(leaf.body, encoding, contentType?.params.get('charset'))
			return mimeType === 'text/html'
				? { text: '', html: text, attachments: [] }
				: { text, html: '', attachments: [] }
		}
		// Only an enclosed part reaches this line with a child: the enclosed message's root.
		const subject = decodeMIMEWords(leaf.parts[0]?.headers.get('subject')?.value ?? '')
		const id = removeComments(leaf.headers.get('content-id')?.value ?? '')
			.replace(/^<|>$/g, '')
			.trim()
		const attachment: EmailAttachment = {
			name:
				disposition?.params.get('filename') ??
				contentType?.params.get('name') ??
				(subject === '' ? FALLBACK_ATTACHMENT_NAME : `${subject}.eml`),
			mimeType,
			bytes: decodeMIMEEncoding(leaf.body, encoding),
			...(id === '' ? {} : { id }),
		}
		return { text: '', html: '', attachments: [attachment] }
	})

	return {
		from,
		to,
		cc,
		subject: decodeMIMEWords(part.headers.get('subject')?.value ?? ''),
		date,
		text: contents.map((content) => content.text).join(''),
		html: contents.map((content) => content.html).join(''),
		attachments: contents.flatMap((content) => content.attachments),
	}
}

/**
 * Collects the root message of a parsed {@link MIMEPart} tree, then each message a part
 * {@link MIME_ENCLOSED_TYPES} lists encloses, depth-first in document order, through
 * {@link extractMessage}.
 *
 * @remarks
 * An enclosed message's own enclosed messages follow it before its next sibling, so a message
 * forwarded inside a forwarded message reads after the message that carries it. Each part is
 * visited once by this walk and once by its own message's walk.
 *
 * @param root - Root MIMEPart from parseMIMEPart
 * @returns The root message, then every enclosed message
 * @throws {@link MSGError} with code `RANGE` when {@link extractMessage} throws it for one message
 *
 * @example
 * ```ts
 * const root = parseMIMEPart(
 * 	new TextEncoder().encode('Content-Type: message/rfc822\r\n\r\nSubject: Inner\r\n\r\nHi'),
 * )
 * collectMessages(root).map((message) => message.subject) // ['', 'Inner']
 * ```
 */
export function collectMessages(root: MIMEPart): readonly EmailMessage[] {
	const enclosed = [root].flatMap(function scanMessages(part: MIMEPart): readonly MIMEPart[] {
		const type = (part.headers.get('content-type')?.value ?? '').toLowerCase()
		return part.parts.flatMap((child) =>
			MIME_ENCLOSED_TYPES.includes(type) ? [child, ...scanMessages(child)] : scanMessages(child),
		)
	})
	return [root, ...enclosed].map((part) => extractMessage(part))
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
		const semicolon = mimeType.indexOf(';')
		const normalized = (semicolon === -1 ? mimeType : mimeType.slice(0, semicolon))
			.trim()
			.toLowerCase()
		const ext = MIME_EXTENSIONS.get(normalized)
		if (ext !== undefined) return ext
	}

	return '.bin'
}

// === HTML Projection Helpers

/**
 * Projects a message's body onto an `@orkestrel/html` document: the parsed `html` body when it is
 * non-empty, else one `pre` element holding the `text` body, else an empty document.
 *
 * @remarks
 * The projection is inert: it judges no URL and drops no node, so a caller composes it with the
 * `@orkestrel/html` sanitize floor, as {@link renderMessageHTML} and {@link renderMessageText} do.
 * The `pre` element holds the text as one text node, so its line endings and spaces stay as the
 * message carries them.
 *
 * @param message - The message whose body to project
 * @returns The body's document, which the caller owns
 * @throws {@link MSGError} with code `RANGE` when the projected body, the `html` body or else the
 * `text` body, holds more than {@link HTML_MAX_LENGTH} code units, or the `html` body holds more
 * than {@link HTML_MAX_OPENERS} `<` characters, before `@orkestrel/html` runs
 *
 * @example
 * ```ts
 * const message = extractMessage(parseMIMEPart(new TextEncoder().encode('\r\nPlain body')))
 * messageToHTML(message).children[0] // a `pre` element holding the text 'Plain body'
 * ```
 */
export function messageToHTML(message: EmailMessage): HTMLDocument {
	const body = message.html === '' ? message.text : message.html
	if (body.length > HTML_MAX_LENGTH) {
		throw new MSGError('RANGE', 'Message body exceeds the longest body the HTML projection reads', {
			length: body.length,
			max: HTML_MAX_LENGTH,
		})
	}
	if (message.html !== '') {
		if (body.length > HTML_MAX_OPENERS) {
			let openers = 0
			for (let index = 0; index < body.length; index++) {
				if (body.charCodeAt(index) === 0x3c) openers++
				if (openers > HTML_MAX_OPENERS) {
					throw new MSGError('RANGE', 'HTML body holds more openers than the projection reads', {
						openers,
						max: HTML_MAX_OPENERS,
					})
				}
			}
		}
		return parseDocument(message.html)
	}
	if (message.text === '') return { category: 'document', children: [] }
	return {
		category: 'document',
		children: [
			{
				category: 'element',
				name: 'pre',
				attributes: [],
				children: [{ category: 'text', value: message.text }],
			},
		],
	}
}

/**
 * Scans a document for the `Content-ID` values its `img` elements reference through a `cid:`
 * `src` URL.
 *
 * @remarks
 * Each `src` reads through {@link parseContentId}, so the ids compare exactly against
 * `EmailAttachment.id`. Any other element and any other URL contribute nothing.
 *
 * @param document - The document to scan, such as the one {@link messageToHTML} returns
 * @returns The referenced ids, in document order
 * @throws {@link MSGError} with code `RANGE` when an `img` `src` names a `cid:` id whose
 * percent-decoded bytes are strict UTF-8 and number at least {@link HOST_MAX_STRING_LENGTH}
 *
 * @example
 * ```ts
 * const message = extractMessage(
 * 	parseMIMEPart(
 * 		new TextEncoder().encode('Content-Type: text/html\r\n\r\n<img src="cid:logo%40example.test">'),
 * 	),
 * )
 * scanContentIds(messageToHTML(message)) // Set { 'logo@example.test' }
 * ```
 */
export function scanContentIds(document: HTMLDocument): ReadonlySet<string> {
	return new Set(
		walkNodes(document).flatMap((node) => {
			if (node.category !== 'element' || node.name !== 'img') return []
			const id = parseContentId(findAttribute(node, 'src') ?? '')
			return id === undefined ? [] : [id]
		}),
	)
}

/**
 * Rewrites the `src` attributes of a document: removes every `src` from every element and gives
 * one back only to an `img` whose `cid:` id has a URL in `sources`.
 *
 * @remarks
 * The rewrite runs on `pruneDocument` from `@orkestrel/html`, which answers an empty document
 * when a step throws. An `img` reads its id through {@link parseContentId}, and its `src` takes
 * the URL that `sources` maps the id to, at the attribute's own position. The returned document
 * judges no URL: a caller applies the sanitize floor to it, as {@link renderMessageHTML} does.
 *
 * @param document - The document to rewrite
 * @param sources - The URL each referenced id resolves to
 * @returns The rewritten document; the input stays unchanged
 *
 * @example
 * ```ts
 * const message = extractMessage(
 * 	parseMIMEPart(
 * 		new TextEncoder().encode('Content-Type: text/html\r\n\r\n<img src="cid:logo@example.test">'),
 * 	),
 * )
 * const sources = new Map([['logo@example.test', 'https://cdn.example.test/logo.png']])
 * rewriteImageSources(messageToHTML(message), sources) // the img's src reads the CDN URL
 * ```
 */
export function rewriteImageSources(
	document: HTMLDocument,
	sources: ReadonlyMap<string, string>,
): HTMLDocument {
	const [rewritten] = pruneDocument(document, (node) => {
		if (node.category !== 'element') return [node]
		const id = node.name === 'img' ? parseContentId(findAttribute(node, 'src') ?? '') : undefined
		const source = id === undefined ? undefined : sources.get(id)
		return [
			{
				...node,
				attributes: node.attributes.flatMap((attribute) => {
					if (lowercaseASCII(attribute.name) !== 'src') return [attribute]
					return source === undefined ? [] : [{ name: 'src', value: source }]
				}),
			},
		]
	})
	return rewritten
}
