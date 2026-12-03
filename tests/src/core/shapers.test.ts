import { describe, expect, it } from 'vitest'
import type { EmailMessage, MSGBurnerEntry, MSGFieldData } from '@src/core'
import {
	burnCFB,
	extractMessage,
	extractMessageFromMSG,
	isMSGError,
	isMSGFile,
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
import { buildEml, readPayload, readByte } from '../../setup.js'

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

describe('extractMessage', () => {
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
})
