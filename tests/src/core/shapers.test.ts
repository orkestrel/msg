import { describe, expect, it } from 'vitest'
import type { EmailMessage, MSGBurnerEntry, MSGFieldData } from '@src/core'
import {
	burnCFB,
	extractMessageFromMSG,
	isMSGError,
	matchesMSG,
	MSG,
	MSG_BURNER_NAME_MAX,
	MSG_BURNER_ROOT_CLSID,
	MSG_CATEGORY_DIRECTORY,
	MSG_CATEGORY_DOCUMENT,
	MSG_CATEGORY_ROOT,
	MSG_DIRECTORY_ENTRY_SIZE,
	MSG_FILE_HEADER,
	MSG_BURNER_DIFAT_HEADER_SLOTS,
	MSG_BURNER_INTS_PER_SECTOR,
	MSG_MINI_SECTOR_SIZE,
	MSG_MINI_STREAM_CUTOFF,
	MSG_SECTOR_SIZE,
} from '@src/core'
import { captureError, requireValue } from '@orkestrel/test'
import { readPayload, readByte } from '../../setup.js'
import { buildCompressedRTF } from '../../setupServer.js'

// Each row reads [Content-ID value, expected id].
const CONTENT_IDS: ReadonlyArray<readonly [string, string | undefined]> = [
	['<x>', 'x'],
	['<part1.abc@example.test>', 'part1.abc@example.test'],
	['bare@example.test', 'bare@example.test'],
	['< spaced@example.test >', 'spaced@example.test'],
	[' <outer@example.test> ', 'outer@example.test'],
	['<>', undefined],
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

		expect(Array.from(result.subarray(0, MSG_FILE_HEADER.length))).toEqual(MSG_FILE_HEADER)
		expect(matchesMSG(result)).toBe(false)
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
		expect(Array.from(result.subarray(0, MSG_FILE_HEADER.length))).toEqual(MSG_FILE_HEADER)
		expect(matchesMSG(result)).toBe(false)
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
