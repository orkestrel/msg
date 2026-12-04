import { describe, expect, it } from 'vitest'
import type { EmailMessage, MIMEPart, MSGBurnerEntry, MSGFieldData } from '@src/core'
import {
	burnCFB,
	collectMessages,
	extractMessage,
	extractMessageFromMSG,
	FALLBACK_ATTACHMENT_NAME,
	isMSGError,
	isMSGFile,
	MIME_MAX_HEADER_BYTES,
	MSG,
	MSG_BURNER_NAME_MAX,
	MSG_BURNER_ROOT_CLSID,
	MSG_CATEGORY_DIRECTORY,
	MSG_CATEGORY_DOCUMENT,
	MSG_CATEGORY_ROOT,
	MSG_DIRECTORY_ENTRY_SIZE,
	MSG_BURNER_DIFAT_HEADER_SLOTS,
	MSG_BURNER_INTS_PER_SECTOR,
	MSG_MINI_SECTOR_SIZE,
	MSG_MINI_STREAM_CUTOFF,
	MSG_SECTOR_SIZE,
	parseMIMEPart,
} from '@src/core'
import { captureError, requireValue } from '@orkestrel/test'
import {
	asciiBytes,
	buildEml,
	CHILDLESS_CONTAINERS,
	NESTED_CONTAINERS,
	readPayload,
	readByte,
} from '../../setup.js'
import { buildCompressedRTF } from '../../setupServer.js'

// A forwarded message: its subject is an RFC 2047 encoded word, and it carries its own attachment.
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
// Each row reads [title, part headers, part body, expected attachment name].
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
// Each row reads [Content-ID value, expected id].
const CONTENT_IDS: ReadonlyArray<readonly [string, string | undefined]> = [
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
// Each row reads [title, part header carrying a literal encoded word in an RFC 2231 value].
const LITERAL_WORD_NAMES: ReadonlyArray<readonly [string, string]> = [
	['filename', "Content-Disposition: attachment; filename*=UTF-8''%3D%3Futf-8%3FQ%3Fx%3F%3D.txt"],
	['name', "Content-Type: application/pdf; name*=UTF-8''%3D%3Futf-8%3FQ%3Fx%3F%3D.txt"],
]

// `<p>Привет</p>` encoded in windows-1251.
const RTF_CYRILLIC_HTML = Uint8Array.from([
	0x3c, 0x70, 0x3e, 0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x3c, 0x2f, 0x70, 0x3e,
])

const RTF_HTML_BODY = buildCompressedRTF(
	new TextEncoder().encode('{\\rtf1\\ansi\\fromhtml1 {\\*\\htmltag <p>}rtf{\\*\\htmltag </p>}}'),
)

const RTF_CORRUPT_BODY = Uint8Array.from(RTF_HTML_BODY, (byte, index) =>
	index === 20 ? byte ^ 0x01 : byte,
)

// Each row reads [case, message fields, expected html].
const MSG_HTML_SOURCES: ReadonlyArray<readonly [string, MSGFieldData, string]> = [
	[
		'the string PidTagHtml ahead of the binary one and the RTF body',
		{
			category: 'msg',
			bodyHTML: '<p>string</p>',
			html: RTF_CYRILLIC_HTML,
			internetCodepage: 1251,
			compressedRTF: RTF_HTML_BODY,
		},
		'<p>string</p>',
	],
	[
		'the binary PidTagHtml in the internet codepage ahead of the RTF body',
		{
			category: 'msg',
			html: RTF_CYRILLIC_HTML,
			internetCodepage: 1251,
			compressedRTF: RTF_HTML_BODY,
		},
		'<p>Привет</p>',
	],
	[
		'the binary PidTagHtml as windows-1252 without an internet codepage',
		{ category: 'msg', html: RTF_CYRILLIC_HTML },
		'<p>Ïðèâåò</p>',
	],
	[
		'the HTML the RTF body encapsulates when no PidTagHtml is present',
		{ category: 'msg', compressedRTF: RTF_HTML_BODY, internetCodepage: 1251 },
		'<p>rtf</p>',
	],
	[
		'an empty html for an RTF body that fails its CRC',
		{ category: 'msg', compressedRTF: RTF_CORRUPT_BODY },
		'',
	],
	[
		'an empty html for an RTF body that encapsulates no HTML',
		{
			category: 'msg',
			compressedRTF: buildCompressedRTF(new TextEncoder().encode('{\\rtf1\\fromtext x}')),
		},
		'',
	],
	[
		'an empty html for an RTF body shorter than its header',
		{ category: 'msg', compressedRTF: new Uint8Array(3) },
		'',
	],
	['an empty html for a message with no HTML source', { category: 'msg' }, ''],
]

// burnCFB reconstitutes a CFB (Compound Binary File) from a flat list of
// MSGBurnerEntry descriptors — root storage at index 0, its children
// reachable through `children` indices. The load-bearing behavior: entries
// below the mini-stream cutoff land in the mini-FAT/mini-stream, entries
// at/above it land in the regular FAT sectors, the directory red-black tree
// is built through compareCFBName (length-first, then case-insensitive)
// ordering, directory entry names are capped at MSG_BURNER_NAME_MAX UTF-16
// units, and every failure surfaces as a typed MSGError (code BURN) — never
// a raw TypeError. Round-trips are verified by re-parsing burned output with the
// real MSG parser, never a mock, as `.claude/rules/tests.md` § Test contract
// requires. These cases are re-homed from the retired MSGBurner.test.ts, calling
// the pure burnCFB shaper directly instead of the retired MSGBurner class.

describe('burnCFB — minimal burn', () => {
	it('burns a root-only entry list into a valid CFB file', () => {
		const entries: MSGBurnerEntry[] = [
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [], length: 0 },
		]

		const result = burnCFB(entries)
		const view = new DataView(result.buffer, result.byteOffset, result.byteLength)

		expect(isMSGFile(view)).toBe(true)
	})

	it('writes the root CLSID a consumer cannot have overwritten', () => {
		// MSG_BURNER_ROOT_CLSID reaches consumers through the barrel and burnCFB copies it
		// into every root entry, so an accepted write would corrupt every later burn.
		expect(Reflect.set(MSG_BURNER_ROOT_CLSID, 0, 0x00)).toBe(false)
		expect(MSG_BURNER_ROOT_CLSID[0]).toBe(0x0b)

		const entries: MSGBurnerEntry[] = [
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [], length: 0 },
		]
		const burned = Array.from(burnCFB(entries)).join(',')

		expect(burned).toContain(Array.from(MSG_BURNER_ROOT_CLSID).join(','))
	})
})

describe('burnCFB — mini-stream cutoff boundary (round-trip)', () => {
	it('burns and round-trips a stream one byte UNDER the cutoff (mini-stream)', () => {
		const payload = Uint8Array.from(
			{ length: MSG_MINI_STREAM_CUTOFF - 1 },
			(_, i) => (i * 5 + 1) % 251,
		)

		const entries: MSGBurnerEntry[] = [
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [1], length: 0 },
			{
				name: '__attach_version1.0_#00000000',
				category: MSG_CATEGORY_DIRECTORY,
				children: [2],
				length: 0,
			},
			{
				name: '__substg1.0_37010102',
				category: MSG_CATEGORY_DOCUMENT,
				provider: readPayload.bind(undefined, payload),
				length: payload.length,
			},
		]

		const binary = burnCFB(entries)
		const parsed = new MSG(binary)
		const attachment = parsed.attachment(0)

		expect(attachment.bytes.length).toBe(payload.length)
		expect(Array.from(attachment.bytes)).toEqual(Array.from(payload))
	})

	it('burns and round-trips a stream one byte OVER the cutoff (standard sectors)', () => {
		const payload = Uint8Array.from(
			{ length: MSG_MINI_STREAM_CUTOFF + 1 },
			(_, i) => (i * 7 + 3) % 251,
		)

		const entries: MSGBurnerEntry[] = [
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [1], length: 0 },
			{
				name: '__attach_version1.0_#00000000',
				category: MSG_CATEGORY_DIRECTORY,
				children: [2],
				length: 0,
			},
			{
				name: '__substg1.0_37010102',
				category: MSG_CATEGORY_DOCUMENT,
				provider: readPayload.bind(undefined, payload),
				length: payload.length,
			},
		]

		const binary = burnCFB(entries)
		const parsed = new MSG(binary)
		const attachment = parsed.attachment(0)

		expect(attachment.bytes.length).toBe(payload.length)
		expect(Array.from(attachment.bytes)).toEqual(Array.from(payload))
	})
})

describe('burnCFB — multiple children and directory ordering', () => {
	it('burns and round-trips several attachments, exercising compareCFBName ordering', () => {
		// Names differing only by case ('a' vs 'B') and by length ('a'/'B' vs
		// 'AA'/'aa') deterministically exercise compareCFBName's length-first,
		// then case-insensitive comparator while building the red-black tree.
		const names = ['B', 'a', 'AA', 'aa']
		const payloads = names.map((_name, index) => {
			const payload = new Uint8Array(10)
			payload.fill(index + 1)
			return payload
		})

		const entries: MSGBurnerEntry[] = [
			{
				name: 'Root Entry',
				category: MSG_CATEGORY_ROOT,
				children: names.map((_, i) => 1 + i * 2),
				length: 0,
			},
		]
		names.forEach((_name, index) => {
			const dirIndex = entries.length
			const docIndex = dirIndex + 1
			const payload = requireValue(payloads[index])
			entries.push({
				name: `__attach_version1.0_#${String(index).padStart(8, '0')}`,
				category: MSG_CATEGORY_DIRECTORY,
				children: [docIndex],
				length: 0,
			})
			entries.push({
				name: '__substg1.0_37010102',
				category: MSG_CATEGORY_DOCUMENT,
				provider: readPayload.bind(undefined, payload),
				length: payload.length,
			})
		})

		const binary = burnCFB(entries)
		const parsed = new MSG(binary)
		const fields = parsed.fields

		expect(fields?.attachments?.length).toBe(names.length)

		const expectedFirstBytes = new Set(payloads.map((payload) => payload[0]))
		const actualFirstBytes = new Set(
			(fields?.attachments ?? []).map((_, index) => {
				const bytes = parsed.attachment(index).bytes
				return requireValue(bytes[0])
			}),
		)
		expect(actualFirstBytes).toEqual(expectedFirstBytes)
	})

	it('writes a valid red-black directory tree for an incomplete level', () => {
		const entries: MSGBurnerEntry[] = [
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [1, 2, 3, 4], length: 0 },
			{ name: 'B', category: MSG_CATEGORY_DOCUMENT, length: 0 },
			{ name: 'a', category: MSG_CATEGORY_DOCUMENT, length: 0 },
			{ name: 'AA', category: MSG_CATEGORY_DOCUMENT, length: 0 },
			{ name: 'aa', category: MSG_CATEGORY_DOCUMENT, length: 0 },
		]

		const binary = burnCFB(entries)
		const view = new DataView(binary.buffer, binary.byteOffset, binary.byteLength)
		const directory = MSG_SECTOR_SIZE
		const root = directory
		const first = directory + MSG_DIRECTORY_ENTRY_SIZE
		const second = directory + MSG_DIRECTORY_ENTRY_SIZE * 2
		const third = directory + MSG_DIRECTORY_ENTRY_SIZE * 3
		const fourth = directory + MSG_DIRECTORY_ENTRY_SIZE * 4

		expect(view.getInt32(root + 0x4c, true)).toBe(1)
		expect(view.getUint8(first + 0x43)).toBe(1)
		expect(view.getInt32(first + 0x44, true)).toBe(2)
		expect(view.getInt32(first + 0x48, true)).toBe(3)
		expect(view.getUint8(second + 0x43)).toBe(1)
		expect(view.getUint8(third + 0x43)).toBe(1)
		expect(view.getInt32(third + 0x48, true)).toBe(4)
		expect(view.getUint8(fourth + 0x43)).toBe(0)
	})
})

describe('burnCFB — directory name cap', () => {
	it('burns fine with a name exactly at the 31 UTF-16 unit cap', () => {
		const name = 'a'.repeat(MSG_BURNER_NAME_MAX)
		expect(name.length).toBe(31)

		const entries: MSGBurnerEntry[] = [
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [1], length: 0 },
			{
				name,
				category: MSG_CATEGORY_DOCUMENT,
				provider: readByte,
				length: 1,
			},
		]

		const result = burnCFB(entries)
		expect(isMSGFile(new DataView(result.buffer, result.byteOffset, result.byteLength))).toBe(true)
	})

	it('throws MSGError(BURN) for a name one unit OVER the cap (32 units)', () => {
		const name = 'a'.repeat(MSG_BURNER_NAME_MAX + 1)
		expect(name.length).toBe(32)

		const entries: MSGBurnerEntry[] = [
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [1], length: 0 },
			{
				name,
				category: MSG_CATEGORY_DOCUMENT,
				provider: readByte,
				length: 1,
			},
		]

		const thrown = captureError(() => burnCFB(entries))

		expect(isMSGError(thrown)).toBe(true)
		expect(isMSGError(thrown) && thrown.code).toBe('BURN')
		expect(isMSGError(thrown) && thrown.message).toMatch(/name|character/i)
	})
})

describe('burnCFB — structurally invalid entries (never a raw TypeError)', () => {
	it('throws MSGError(BURN), not a raw TypeError, for an oversized name nested deep in the tree', () => {
		// The only validated invariant burnCFB enforces on a directory entry is
		// the MSG_BURNER_NAME_MAX name-length cap (see the "name cap" suite
		// above). This exercises that same guard at a NON-root tree position —
		// a document nested inside a directory nested inside the root —
		// confirming the validation applies uniformly across the tree
		// structure rather than only at the top level, and that the failure is
		// always a typed MSGError rather than an unguarded TypeError from
		// malformed traversal.
		const oversized = 'x'.repeat(MSG_BURNER_NAME_MAX + 1)

		const entries: MSGBurnerEntry[] = [
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [1], length: 0 },
			{
				name: '__attach_version1.0_#00000000',
				category: MSG_CATEGORY_DIRECTORY,
				children: [2],
				length: 0,
			},
			{
				name: oversized,
				category: MSG_CATEGORY_DOCUMENT,
				provider: readByte,
				length: 1,
			},
		]

		const thrown = captureError(() => burnCFB(entries))

		expect(isMSGError(thrown)).toBe(true)
		expect(isMSGError(thrown) && thrown.code).toBe('BURN')
		expect(thrown instanceof TypeError).toBe(false)
	})

	it('throws MSGError(BURN) for a stream length the 32-bit size field cannot hold', () => {
		const entries: MSGBurnerEntry[] = [
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [1], length: 0 },
			{ name: '__substg1.0_0037001F', category: MSG_CATEGORY_DOCUMENT, length: 2 ** 32 },
		]

		const thrown = captureError(() => burnCFB(entries))

		expect(isMSGError(thrown) && thrown.code).toBe('BURN')
		expect(isMSGError(thrown) && thrown.context).toEqual({ index: 1, length: 2 ** 32 })
	})

	it('rejects a cyclic directory graph with MSGError(BURN)', () => {
		const entries: MSGBurnerEntry[] = [
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [1], length: 0 },
			{ name: 'First', category: MSG_CATEGORY_DIRECTORY, children: [2], length: 0 },
			{ name: 'Second', category: MSG_CATEGORY_DIRECTORY, children: [1], length: 0 },
		]

		const thrown = captureError(() => burnCFB(entries))

		expect(isMSGError(thrown)).toBe(true)
		expect(isMSGError(thrown) && thrown.code).toBe('BURN')
	})
})

describe('burnCFB — allocation boundaries (round-trip)', () => {
	// A directory sector holds `perDirectory` entries, a FAT sector links `perFat` data sectors
	// (one slot is the chain link), and a mini-FAT sector holds `perMiniFat` mini-sector links.
	// Each row states the sector counts its layout must produce, derived from the constants, and
	// its sizes follow from those counts: `links` is every sector the FAT chains besides FAT and
	// DIFAT sectors themselves.
	const perDirectory = MSG_SECTOR_SIZE / MSG_DIRECTORY_ENTRY_SIZE
	const perFat = MSG_BURNER_INTS_PER_SECTOR - 1
	const perMiniFat = MSG_BURNER_INTS_PER_SECTOR
	const cutoffSectors = MSG_MINI_STREAM_CUTOFF / MSG_SECTOR_SIZE
	const miniDataFull = (perMiniFat * MSG_MINI_SECTOR_SIZE) / MSG_SECTOR_SIZE
	const headerFat = MSG_BURNER_DIFAT_HEADER_SLOTS
	const difatFull = headerFat + perFat
	const rootDocuments = ['__substg1.0_0037001F', '__substg1.0_0C1A001F']
	const headerLinks = headerFat * perFat
	const fullLinks = difatFull * perFat - 1

	const rows = [
		{
			label: 'a directory filling one sector',
			sizes: [MSG_MINI_STREAM_CUTOFF],
			empties: perDirectory - 3,
			links: 1 + cutoffSectors,
			fat: 1,
			difat: 0,
			miniFat: 0,
		},
		{
			label: 'a directory spilling into a second sector',
			sizes: [MSG_MINI_STREAM_CUTOFF],
			empties: perDirectory - 2,
			links: 2 + cutoffSectors,
			fat: 1,
			difat: 0,
			miniFat: 0,
		},
		{
			label: 'a stream one byte under the mini-stream cutoff',
			sizes: [MSG_MINI_STREAM_CUTOFF - 1],
			empties: 0,
			links: 1 + 1 + cutoffSectors,
			fat: 1,
			difat: 0,
			miniFat: 1,
		},
		{
			label: 'a stream at the mini-stream cutoff',
			sizes: [MSG_MINI_STREAM_CUTOFF],
			empties: 0,
			links: 1 + cutoffSectors,
			fat: 1,
			difat: 0,
			miniFat: 0,
		},
		{
			label: 'a mini-FAT filling one sector',
			sizes: [
				MSG_MINI_STREAM_CUTOFF - MSG_MINI_SECTOR_SIZE,
				MSG_MINI_STREAM_CUTOFF - MSG_MINI_SECTOR_SIZE,
				perMiniFat * MSG_MINI_SECTOR_SIZE - 2 * (MSG_MINI_STREAM_CUTOFF - MSG_MINI_SECTOR_SIZE),
			],
			empties: 0,
			links: Math.ceil((1 + 2 * 3) / perDirectory) + 1 + miniDataFull,
			fat: 1,
			difat: 0,
			miniFat: 1,
		},
		{
			label: 'a mini-FAT spilling into a second sector',
			sizes: [
				MSG_MINI_STREAM_CUTOFF - MSG_MINI_SECTOR_SIZE,
				MSG_MINI_STREAM_CUTOFF - MSG_MINI_SECTOR_SIZE,
				perMiniFat * MSG_MINI_SECTOR_SIZE -
					2 * (MSG_MINI_STREAM_CUTOFF - MSG_MINI_SECTOR_SIZE) +
					MSG_MINI_SECTOR_SIZE,
			],
			empties: 0,
			links: Math.ceil((1 + 2 * 3) / perDirectory) + 2 + miniDataFull + 1,
			fat: 1,
			difat: 0,
			miniFat: 2,
		},
		{
			label: 'a FAT of one sector',
			sizes: [(perFat - 1) * MSG_SECTOR_SIZE],
			empties: 0,
			links: perFat,
			fat: 1,
			difat: 0,
			miniFat: 0,
		},
		{
			label: 'a FAT grown to two sectors',
			sizes: [perFat * MSG_SECTOR_SIZE],
			empties: 0,
			links: perFat + 1,
			fat: 2,
			difat: 0,
			miniFat: 0,
		},
		{
			label: 'a FAT at the header DIFAT capacity',
			sizes: [(headerLinks - 1) * MSG_SECTOR_SIZE],
			empties: 0,
			links: headerLinks,
			fat: headerFat,
			difat: 0,
			miniFat: 0,
		},
		{
			label: 'a FAT one sector past the header DIFAT capacity',
			sizes: [headerLinks * MSG_SECTOR_SIZE],
			empties: 0,
			links: headerLinks + 1,
			fat: headerFat + 1,
			difat: 1,
			miniFat: 0,
		},
		{
			label: 'a first DIFAT sector exactly full',
			sizes: [(fullLinks - 1) * MSG_SECTOR_SIZE],
			empties: 0,
			links: fullLinks,
			fat: difatFull,
			difat: 1,
			miniFat: 0,
		},
		{
			label: 'a FAT one sector past the first DIFAT sector',
			sizes: [fullLinks * MSG_SECTOR_SIZE],
			empties: 0,
			links: fullLinks + 1,
			fat: difatFull + 1,
			difat: 2,
			miniFat: 0,
		},
	]

	it.each(rows)('round-trips $label', (row) => {
		const payloads = row.sizes.map((size, index) =>
			Uint8Array.from({ length: size }, (_, offset) => (offset * 7 + index * 13 + 3) % 251),
		)
		// Entries sit in the order the parser re-emits them (shorter names first), so a re-burn
		// keeps every entry index and the fields compare equal.
		const first = 1 + row.empties
		const attachments = payloads.flatMap((payload, index): MSGBurnerEntry[] => [
			{
				name: `__attach_version1.0_#${String(index).padStart(8, '0')}`,
				category: MSG_CATEGORY_DIRECTORY,
				children: [first + index * 2 + 1],
				length: 0,
			},
			{
				name: '__substg1.0_37010102',
				category: MSG_CATEGORY_DOCUMENT,
				provider: readPayload.bind(undefined, payload),
				length: payload.length,
			},
		])
		const empties = rootDocuments
			.slice(0, row.empties)
			.map((name): MSGBurnerEntry => ({ name, category: MSG_CATEGORY_DOCUMENT, length: 0 }))
		const children = [
			...empties.map((_, index) => 1 + index),
			...payloads.map((_, index) => first + index * 2),
		]
		const entries: MSGBurnerEntry[] = [
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children, length: 0 },
			...empties,
			...attachments,
		]

		const binary = burnCFB(entries)
		const view = new DataView(binary.buffer, binary.byteOffset, binary.byteLength)
		const parsed = new MSG(binary)
		const mismatches = payloads.map((payload, index) => {
			const bytes = parsed.attachment(index).bytes
			return bytes.length === payload.length
				? bytes.findIndex((byte, offset) => byte !== payload[offset])
				: payload.length
		})

		expect(parsed.fields?.attachments?.length).toBe(payloads.length)
		expect(mismatches).toEqual(payloads.map(() => -1))
		expect(new MSG(parsed.burn()).fields).toEqual(parsed.fields)
		expect(view.getInt32(0x2c, true)).toBe(row.fat)
		expect(view.getInt32(0x48, true)).toBe(row.difat)
		expect(view.getInt32(0x40, true)).toBe(row.miniFat)
		expect(binary.length).toBe(MSG_SECTOR_SIZE * (1 + row.links + row.fat + row.difat))
	})
})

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

	it.each(CONTENT_IDS)('reads the Content-ID %j as the id %j', (contentId, expected) => {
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

describe('extractMessageFromMSG', () => {
	it('extracts a structured EmailMessage from a MSGReaderInterface-shaped reader', () => {
		const fields: MSGFieldData = {
			category: 'msg',
			subject: 'Hi there',
			senderName: 'Alice',
			senderEmail: 'alice@example.com',
			body: 'plain body',
			recipients: [{ category: 'recipient', name: 'Bob', email: 'bob@example.com', role: 'to' }],
			attachments: [],
		}
		const message: EmailMessage = extractMessageFromMSG({
			parse: () => fields,
			attachment: () => {
				throw new Error('no attachments')
			},
		})

		expect(message.subject).toBe('Hi there')
		expect(message.from).toBe('Alice <alice@example.com>')
		expect(message.to).toEqual(['Bob <bob@example.com>'])
		expect(message.text).toBe('plain body')
	})

	it('skips an attachment whose extraction throws, without failing the message', () => {
		const fields: MSGFieldData = {
			category: 'msg',
			subject: 'With attachment',
			attachments: [
				{ category: 'attachment', fileName: 'broken.bin', mimeType: 'application/octet-stream' },
			],
		}
		const message: EmailMessage = extractMessageFromMSG({
			parse: () => fields,
			attachment: () => {
				throw new Error('corrupt stream')
			},
		})

		expect(message.attachments).toEqual([])
	})

	it('keeps a hidden attachment and one that embeds a message, in order, with the bytes the source reads', () => {
		const fields: MSGFieldData = {
			category: 'msg',
			attachments: [
				{ category: 'attachment', attachmentHidden: true, mimeType: 'image/png' },
				{ category: 'attachment', embedded: true, nested: { category: 'msg', subject: 'Inner' } },
				{ category: 'attachment' },
			],
		}
		const message = extractMessageFromMSG({
			parse: () => fields,
			attachment: (index) => ({ name: `a${index}`, bytes: Uint8Array.of(index) }),
		})

		expect(message.attachments).toStrictEqual([
			{ name: 'a0', mimeType: 'image/png', bytes: Uint8Array.of(0) },
			{ name: 'a1', mimeType: 'application/octet-stream', bytes: Uint8Array.of(1) },
			{ name: 'a2', mimeType: 'application/octet-stream', bytes: Uint8Array.of(2) },
		])
	})

	it.each(CONTENT_IDS)('reads the contentId %s as the id %s', (contentId, id) => {
		const message = extractMessageFromMSG({
			parse: () => ({ category: 'msg', attachments: [{ category: 'attachment', contentId }] }),
			attachment: () => ({ name: 'logo.png', bytes: new Uint8Array(0) }),
		})

		expect(message.attachments[0]?.id).toBe(id)
		expect(message.attachments[0] !== undefined && 'id' in message.attachments[0]).toBe(
			id !== undefined,
		)
	})

	it.each(MSG_HTML_SOURCES)('reads %s', (_, fields, html) => {
		const message = extractMessageFromMSG({
			parse: () => fields,
			attachment: () => {
				throw new Error('no attachments')
			},
		})

		expect(message.html).toBe(html)
	})
})
