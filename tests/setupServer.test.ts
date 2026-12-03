import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { captureError } from '@orkestrel/test'
import {
	FALLBACK_ATTACHMENT_NAME,
	MSG,
	MSG_CATEGORY_DIRECTORY,
	MSG_CATEGORY_DOCUMENT,
	MSG_FIELD_TYPES,
	MSG_PIDLIDS,
	RTF_COMPRESSED_MAGIC,
	RTF_MAX_DEPTH,
	RTF_UNCOMPRESSED_MAGIC,
	decompressRTF,
	fileTimeToUTCString,
	isMSGFile,
	readMicrosoftUUID,
} from '@src/core'
import { asciiBytes, patchBytes } from './setup.js'
import {
	BURN_EDGES,
	EMBEDDED_NAMES,
	PROPERTY_TAGS,
	PSETID_APPOINTMENT,
	buildBurnFile,
	buildChainFile,
	buildCompoundFile,
	buildMessageFile,
	buildMessageNodes,
	buildNameStorage,
	collectCompoundEntries,
	computeBurnVolume,
	embedMessage,
	embedPropertyStream,
	encodeFileTimeValue,
	encodeFixedValue,
	encodeMicrosoftUUID,
	encodeNameString,
	encodeUnicodeValue,
	FIXTURES_ROOT,
	MATRIX_DIRECTORY,
	MSG_AREAS,
	MSG_BOUNDARIES,
	MSG_CONDITIONS,
	MSG_INPUT_FORMS,
	MSG_SPOKEN_RULES,
	RTF_LEXER_DEPTHS,
	RTF_LEXER_EVENTS,
	RTF_LEXER_OUTPUTS,
	RTF_LEXER_STATES,
	WORKSPACE_ROOT,
	buildCompressedRTF,
	buildHTMLMessage,
	buildMsgSubject,
	collectMsgCases,
	collectRTFCases,
	computeRTFCRC,
	frameCompressedRTF,
	locateFATEntry,
	moveStreamTail,
	readFixture,
} from './setupServer.js'

// `tests/setupServer.ts` is the one fixture loader the core suites read binary email
// fixtures through, so each case asserts the contract those suites depend on and derives
// its expectation by a route the module does not share: an absolute path built from the
// workspace root against the module's own join, and a direct `readFileSync` of the same
// file against the loader's copy.

describe('WORKSPACE_ROOT', () => {
	it('names an absolute directory holding this workspace, not the runner working directory', () => {
		expect(isAbsolute(WORKSPACE_ROOT)).toBe(true)
		expect(readFileSync(join(WORKSPACE_ROOT, 'package.json'), 'utf8')).toContain('"@orkestrel/msg"')
	})
})

describe('FIXTURES_ROOT', () => {
	it('resolves under the workspace root rather than relative to the caller', () => {
		expect(FIXTURES_ROOT).toBe(join(WORKSPACE_ROOT, 'tests', 'src', 'core', 'fixtures'))
		expect(readFileSync(join(FIXTURES_ROOT, 'test.msg')).length).toBeGreaterThan(0)
	})
})

describe('readFixture', () => {
	it('returns the fixture bytes the platform reader produces', () => {
		const bytes = readFixture('test.msg')
		const direct = readFileSync(join(FIXTURES_ROOT, 'test.msg'))

		expect(bytes.length).toBe(direct.length)
		expect(Array.from(bytes.subarray(0, 8))).toEqual(Array.from(direct.subarray(0, 8)))
	})

	it('returns bytes it owns, so a caller slicing them cannot reach the read buffer', () => {
		// `readFileSync` returns a Node Buffer, whose own `slice` shares memory. Three
		// suites read the same fixtures, so an aliased slice would let one suite's edit
		// land in another's bytes.
		const bytes = readFixture('test.msg')
		const slice = bytes.slice(0, 8)
		slice[0] = 0x00

		expect(bytes[0]).toBe(0xd0)
		expect(readFixture('test.msg')[0]).toBe(0xd0)
	})

	it('resolves each name against the fixtures directory rather than the caller directory', () => {
		expect(readFixture('attachmentFiles.msg').length).toBeGreaterThan(0)
		expect(readFixture('msgInMsg.msg').length).toBeGreaterThan(0)
	})

	it('propagates the read error for a name the fixtures directory does not hold', () => {
		const thrown = captureError(() => readFixture('absent.msg'))

		expect(thrown).toBeInstanceOf(Error)
		expect(String(thrown)).toContain('absent.msg')
	})
})

describe('MATRIX_DIRECTORY', () => {
	it('names the matrices directory', () => {
		expect(MATRIX_DIRECTORY).toContain('matrices')
	})
})

describe('MSG_AREAS', () => {
	it('exposes the msg area catalog', () => {
		expect(MSG_AREAS.length).toBe(7)
	})
})

describe('MSG_INPUT_FORMS', () => {
	it('exposes the raw and descriptor input forms', () => {
		expect(MSG_INPUT_FORMS).toEqual(['raw', 'descriptor'])
	})
})

describe('MSG_BOUNDARIES', () => {
	it('exposes the constructor, result, and helper boundaries', () => {
		expect(MSG_BOUNDARIES).toEqual(['constructor', 'result', 'helper'])
	})
})

describe('MSG_CONDITIONS', () => {
	it('exposes the msg condition catalog, the burn volume bound and the shared directory entry included', () => {
		expect(MSG_CONDITIONS.length).toBe(34)
		expect(MSG_CONDITIONS).toContain('burnVolumeOverBound')
		expect(MSG_CONDITIONS).toContain('directoryEntryShared')
	})
})

describe('MSG_SPOKEN_RULES', () => {
	it('exposes the spoken rule catalog', () => {
		expect(MSG_SPOKEN_RULES.length).toBe(2)
	})
})

describe('buildMsgSubject', () => {
	it('builds default msg matrix subjects with expected fields', () => {
		const defaultSubject = buildMsgSubject({ area: 'header', condition: 'hugeBatCount' })
		expect(defaultSubject.area).toBe('header')
		expect(defaultSubject.inputForm).toBe('na')
	})
})

describe('collectMsgCases', () => {
	it('collects real msg parser, burner, and MIME observation cases', () => {
		const cases = collectMsgCases()
		expect(cases.length).toBe(34)
		expect(cases.map((entry) => entry.label)).toContain('burn/burnVolumeOverBound')
		expect(
			cases.find((entry) => entry.label === 'directory/directoryEntryShared')?.observed,
		).toEqual({ behavior: 'cycleRefused', format: 'msg', errorCode: 'CYCLE' })
	})
})

describe('RTF_LEXER_STATES', () => {
	it('lists the six lexer states and the two terminal readings', () => {
		expect(RTF_LEXER_STATES).toEqual([
			'text',
			'escape',
			'word',
			'parameter',
			'hex',
			'nibble',
			'end',
			'refused',
		])
	})
})

describe('RTF_LEXER_EVENTS', () => {
	it('carries each event by one distinct byte', () => {
		const samples = Object.values(RTF_LEXER_EVENTS)
		expect(samples.every((sample) => sample.length === 1)).toBe(true)
		expect(new Set(samples).size).toBe(Object.keys(RTF_LEXER_EVENTS).length)
		expect(RTF_LEXER_EVENTS['hexLetter']).toMatch(/^[a-f]$/u)
		expect(RTF_LEXER_EVENTS['letter']).toMatch(/^[g-z]$/u)
	})
})

describe('RTF_LEXER_DEPTHS', () => {
	it('spans no group, the outer group, a nested group, and the depth cap', () => {
		expect(RTF_LEXER_DEPTHS).toEqual({ zero: 0, outer: 1, inner: 2, full: RTF_MAX_DEPTH })
	})
})

describe('RTF_LEXER_OUTPUTS', () => {
	it('lists every output the matrix names', () => {
		expect(RTF_LEXER_OUTPUTS).toEqual([
			'nothing',
			'byte',
			'decoded',
			'break',
			'ignorable',
			'refused',
		])
	})
})

describe('collectRTFCases', () => {
	const cases = collectRTFCases()

	it('observes one fitting target for every state, event, and depth cell', () => {
		expect(cases).toHaveLength(
			RTF_LEXER_STATES.length *
				Object.keys(RTF_LEXER_EVENTS).length *
				Object.keys(RTF_LEXER_DEPTHS).length,
		)
		expect(
			cases.filter(({ observed }) => !RTF_LEXER_STATES.includes(String(observed['to']))),
		).toEqual([])
		expect(
			cases.filter(({ observed }) => !RTF_LEXER_OUTPUTS.includes(String(observed['output']))),
		).toEqual([])
	})
})

describe('computeRTFCRC', () => {
	it('matches the CRC the MS-OXRTFCP worked example header carries', () => {
		const content = Uint8Array.from([
			0x03, 0x00, 0x0a, 0x00, 0x72, 0x63, 0x70, 0x67, 0x31, 0x32, 0x35, 0x42, 0x32, 0x0a, 0xf3,
			0x20, 0x68, 0x65, 0x6c, 0x09, 0x00, 0x20, 0x62, 0x77, 0x05, 0xb0, 0x6c, 0x64, 0x7d, 0x0a,
			0x80, 0x0f, 0xa0,
		])
		expect(computeRTFCRC(content)).toBe(0xa7c7c5f1)
	})

	it('answers 0 for no content', () => {
		expect(computeRTFCRC(new Uint8Array())).toBe(0)
	})
})

describe('frameCompressedRTF', () => {
	it('writes COMPSIZE, RAWSIZE, COMPTYPE, and the content CRC ahead of the content', () => {
		const content = Uint8Array.from([0x00, 0x61])
		const body = frameCompressedRTF(content, 9)
		const view = new DataView(body.buffer)

		expect([0, 4, 8, 12].map((offset) => view.getUint32(offset, true))).toEqual([
			14,
			9,
			RTF_COMPRESSED_MAGIC,
			computeRTFCRC(content),
		])
		expect(Array.from(body.subarray(16))).toEqual([0x00, 0x61])
	})

	it('writes a zero CRC for MELA content', () => {
		const body = frameCompressedRTF(Uint8Array.from([0x7b]), 1, RTF_UNCOMPRESSED_MAGIC)
		expect(new DataView(body.buffer).getUint32(12, true)).toBe(0)
	})
})

describe('buildCompressedRTF', () => {
	it('frames literal tokens and the end reference at dictionary position 209 for two bytes', () => {
		const content = [0x04, 0x61, 0x62, 0x0d, 0x10]
		const crc = computeRTFCRC(Uint8Array.from(content))
		expect(Array.from(buildCompressedRTF(Uint8Array.from([0x61, 0x62])))).toEqual([
			17,
			0,
			0,
			0,
			2,
			0,
			0,
			0,
			0x4c,
			0x5a,
			0x46,
			0x75,
			crc & 0xff,
			(crc >>> 8) & 0xff,
			(crc >>> 16) & 0xff,
			crc >>> 24,
			...content,
		])
	})

	it('opens a second control byte after eight literal tokens', () => {
		const body = buildCompressedRTF(Uint8Array.from('abcdefgh', (letter) => letter.charCodeAt(0)))
		expect(body[16]).toBe(0x00)
		expect(body[25]).toBe(0x01)
		expect(decompressRTF(body)?.length).toBe(8)
	})

	it('frames MELA content as the bytes themselves with a zero CRC', () => {
		expect(
			Array.from(buildCompressedRTF(Uint8Array.from([0x7b, 0x7d]), RTF_UNCOMPRESSED_MAGIC)),
		).toEqual([14, 0, 0, 0, 2, 0, 0, 0, 0x4d, 0x45, 0x4c, 0x41, 0, 0, 0, 0, 0x7b, 0x7d])
	})

	it('writes the given COMPTYPE over LZFu-shaped content', () => {
		const body = buildCompressedRTF(Uint8Array.from([0x61]), 0x12345678)
		expect(new DataView(body.buffer).getUint32(8, true)).toBe(0x12345678)
		expect(new DataView(buildCompressedRTF(new Uint8Array()).buffer).getUint32(8, true)).toBe(
			RTF_COMPRESSED_MAGIC,
		)
	})
})

describe('buildHTMLMessage', () => {
	it('burns a .msg whose root carries each given HTML source', () => {
		const html = Uint8Array.from([0x3c, 0x70, 0x3e])
		const compressedRTF = buildCompressedRTF(Uint8Array.from([0x7b, 0x7d]))
		const fields = new MSG(
			buildHTMLMessage({ bodyHTML: '<b>Ж</b>', html, compressedRTF, internetCodepage: 1251 }),
		).fields

		expect(fields?.bodyHTML).toBe('<b>Ж</b>')
		expect(Array.from(fields?.html ?? [])).toEqual(Array.from(html))
		expect(Array.from(fields?.compressedRTF ?? [])).toEqual(Array.from(compressedRTF))
		expect(fields?.internetCodepage).toBe(1251)
	})

	it('omits every source it is not given', () => {
		const fields = new MSG(buildHTMLMessage({})).fields

		expect(fields?.bodyHTML).toBeUndefined()
		expect(fields?.html).toBeUndefined()
		expect(fields?.compressedRTF).toBeUndefined()
		expect(fields?.internetCodepage).toBeUndefined()
	})
})

describe('PROPERTY_TAGS', () => {
	it('carries in every tag a property type MSG_FIELD_TYPES decodes', () => {
		expect(
			Object.values(PROPERTY_TAGS).filter(
				(tag) => MSG_FIELD_TYPES[(tag & 0xffff).toString(16).padStart(4, '0')] === undefined,
			),
		).toEqual([])
	})
})

describe('PSETID_APPOINTMENT', () => {
	it('names the MSG_PIDLIDS set that maps long id 0x820D to appointmentStart', () => {
		expect(MSG_PIDLIDS[PSETID_APPOINTMENT]?.[0x820d]).toBe('appointmentStart')
	})
})

describe('encodeUnicodeValue', () => {
	it('encodes text as NUL-terminated UTF-16LE', () => {
		expect(Array.from(encodeUnicodeValue('Hé'))).toEqual([0x48, 0, 0xe9, 0, 0, 0])
	})
})

describe('encodeFixedValue', () => {
	it('writes the low and the high word little-endian, the high word defaulting to 0', () => {
		expect(Array.from(encodeFixedValue(0x01020304, 5))).toEqual([4, 3, 2, 1, 5, 0, 0, 0])
		expect(Array.from(encodeFixedValue(0xffffffff))).toEqual([255, 255, 255, 255, 0, 0, 0, 0])
	})
})

describe('encodeFileTimeValue', () => {
	it('encodes the FILETIME epoch as zero and a date as the ticks fileTimeToUTCString reads back', () => {
		const date = new Date('2026-12-01T10:00:00Z')
		const view = new DataView(encodeFileTimeValue(date).buffer)

		expect(Array.from(encodeFileTimeValue(new Date('1601-01-01T00:00:00Z')))).toEqual(
			Array.from({ length: 8 }, () => 0),
		)
		expect(fileTimeToUTCString(view.getUint32(0, true), view.getUint32(4, true))).toBe(
			date.toUTCString(),
		)
	})
})

describe('encodeMicrosoftUUID', () => {
	it('lays a UUID out mixed-endian, as readMicrosoftUUID reads it back', () => {
		const bytes = encodeMicrosoftUUID('00062002-0000-0000-c000-000000000046')

		expect(Array.from(bytes.subarray(0, 4))).toEqual([0x02, 0x20, 0x06, 0x00])
		expect(readMicrosoftUUID(bytes, 0)).toBe('00062002-0000-0000-c000-000000000046')
	})
})

describe('collectCompoundEntries', () => {
	it('flattens nodes depth-first from the start index and lists the indices of the top nodes', () => {
		const tree = collectCompoundEntries(
			[
				{ name: 'a', bytes: asciiBytes('x') },
				{ name: 's', children: [{ name: 'b' }, { name: 't', children: [] }] },
				{ name: 'c' },
			],
			1,
		)

		expect(tree.children).toEqual([1, 2, 5])
		expect(tree.entries.map((entry) => [entry.name, entry.children])).toEqual([
			['a', undefined],
			['s', [3, 4]],
			['b', undefined],
			['t', []],
			['c', undefined],
		])
		expect(tree.entries.map((entry) => entry.category)).toEqual([
			MSG_CATEGORY_DOCUMENT,
			MSG_CATEGORY_DIRECTORY,
			MSG_CATEGORY_DOCUMENT,
			MSG_CATEGORY_DIRECTORY,
			MSG_CATEGORY_DOCUMENT,
		])
		expect(tree.entries[0]?.provider?.()).toStrictEqual(asciiBytes('x'))
	})
})

describe('buildCompoundFile', () => {
	it('burns a compound file whose root holds the given nodes', () => {
		const bytes = buildCompoundFile([
			{ name: '__substg1.0_0037001F', bytes: encodeUnicodeValue('Built') },
		])

		expect(isMSGFile(new DataView(bytes.buffer))).toBe(true)
		expect(new MSG(bytes).fields?.subject).toBe('Built')
	})
})

describe('buildMessageNodes', () => {
	it('writes the property stream after the header the object kind takes, then its streams and storages', () => {
		const nodes = buildMessageNodes(
			{
				properties: [[PROPERTY_TAGS.messageCodepage, encodeFixedValue(1251)]],
				streams: [[PROPERTY_TAGS.subject, encodeUnicodeValue('S')]],
				recipients: [{}],
				attachments: [{}, {}],
				object: {},
				nodes: [{ name: 'Extra' }],
			},
			24,
		)
		const stream = nodes[0]?.bytes ?? new Uint8Array(0)
		const view = new DataView(stream.buffer)

		expect(nodes.map((node) => node.name)).toEqual([
			'__properties_version1.0',
			'__substg1.0_0037001F',
			'__recip_version1.0_#00000000',
			'__attach_version1.0_#00000000',
			'__attach_version1.0_#00000001',
			'__substg1.0_3701000D',
			'Extra',
		])
		expect(stream.length).toBe(24 + 16)
		expect([view.getUint32(24, true), view.getUint32(32, true)]).toEqual([0x3ffd0003, 1251])
		expect(nodes[5]?.children?.[0]?.bytes?.length).toBe(24)
		expect(nodes[2]?.children?.[0]?.bytes?.length).toBe(8)
	})
})

describe('buildMessageFile', () => {
	it('builds a .msg file the parser reads the fixture fields from', () => {
		const fields = new MSG(
			buildMessageFile({
				properties: [[PROPERTY_TAGS.messageCodepage, encodeFixedValue(1251)]],
				streams: [[PROPERTY_TAGS.subject, encodeUnicodeValue('Built')]],
				attachments: [{ streams: [[PROPERTY_TAGS.fileName, encodeUnicodeValue('a.txt')]] }],
			}),
		).fields

		expect([fields?.subject, fields?.messageCodepage]).toEqual(['Built', 1251])
		expect(fields?.attachments?.map((attachment) => attachment.fileName)).toEqual(['a.txt'])
	})
})

describe('embedMessage', () => {
	it('builds an attachment carrying afEmbeddedMessage, its streams, and the message as its object', () => {
		const streams = [[PROPERTY_TAGS.fileName, encodeUnicodeValue('f.msg')]] as const
		const attachment = embedMessage({ streams: [] }, streams)

		expect(attachment.properties?.map(([tag, value]) => [tag, Array.from(value)])).toEqual([
			[0x37050003, [5, 0, 0, 0, 0, 0, 0, 0]],
		])
		expect(attachment.streams).toBe(streams)
		expect(attachment.object).toEqual({ streams: [] })
		expect(embedMessage({}).streams).toEqual([])
	})
})

describe('embedPropertyStream', () => {
	it('builds an afEmbeddedMessage attachment whose embedded storage holds the given property stream and value streams', () => {
		const stream = new Uint8Array(16).fill(0x11)
		const attachment = embedPropertyStream(stream, [
			[PROPERTY_TAGS.subject, encodeUnicodeValue('Inner')],
		])
		const storage = attachment.nodes?.[0]

		expect(attachment.properties?.map(([tag, value]) => [tag, Array.from(value)])).toEqual([
			[0x37050003, [5, 0, 0, 0, 0, 0, 0, 0]],
		])
		expect(storage?.name).toBe('__substg1.0_3701000D')
		expect(storage?.children?.map((node) => node.name)).toEqual([
			'__properties_version1.0',
			'__substg1.0_0037001F',
		])
		expect(storage?.children?.[0]?.bytes).toBe(stream)
		expect(embedPropertyStream(stream).nodes?.[0]?.children).toHaveLength(1)
	})

	it('builds an embedding the parser chains as a message when the stream holds the 24-byte header', () => {
		const bytes = buildMessageFile({
			attachments: [
				embedPropertyStream(new Uint8Array(24), [
					[PROPERTY_TAGS.subject, encodeUnicodeValue('Inner')],
				]),
			],
		})

		expect(new MSG(bytes).chain.messages.map((message) => message.subject)).toEqual(['', 'Inner'])
	})
})

describe('buildChainFile', () => {
	it('writes a 1024-byte compound file whose one FAT sector opens the directory chain and holds the given links', () => {
		const bytes = buildChainFile([
			[0, 1],
			[1, 2],
		])
		const view = new DataView(bytes.buffer)

		expect(bytes.length).toBe(1024)
		expect(isMSGFile(view)).toBe(true)
		expect([0x2c, 0x30, 0x4c].map((offset) => view.getInt32(offset, true))).toEqual([1, 0, 0])
		expect([0, 1, 2, 127].map((sector) => view.getInt32(512 + 4 * sector, true))).toEqual([
			1, 2, -1, -1,
		])
		expect(new DataView(buildChainFile([[0, 2]]).buffer).getInt32(512, true)).toBe(2)
	})
})

describe('locateFATEntry', () => {
	it('returns the offset of the FAT entry in the FAT sector the header lists for the sector', () => {
		const bytes = buildChainFile([])
		const second = patchBytes(bytes, [[0x50, 1]])

		expect([0, 1, 127].map((sector) => locateFATEntry(bytes, sector))).toEqual([512, 516, 1020])
		expect([128, 129].map((sector) => locateFATEntry(second, sector))).toEqual([1024, 1028])
	})
})

describe('moveStreamTail', () => {
	it('appends the bytes the last link needs and rewrites only the FAT entry that names that link', () => {
		const bytes = readFixture('test.msg')
		const moved = moveStreamTail(bytes, '__substg1.0_37010102')
		const data = new MSG(bytes).attachment(0).bytes
		const changed = Array.from(bytes.keys()).filter((index) => bytes[index] !== moved[index])
		const view = new DataView(moved.buffer)

		expect(moved.length - bytes.length).toBe(data.length % 512)
		expect(moved.subarray(bytes.length)).toEqual(data.subarray(data.length - (data.length % 512)))
		expect(changed.length).toBeGreaterThan(0)
		expect(changed.at(-1) ?? 0).toBeLessThan((changed[0] ?? 0) + 4)
		expect(view.getInt32((changed[0] ?? 0) - ((changed[0] ?? 0) % 4), true)).toBe(
			bytes.length / 512 - 1,
		)
	})

	it('throws for a name no stream in regular sectors carries', () => {
		expect(() => moveStreamTail(readFixture('test.msg'), '__substg1.0_0037001F')).toThrow(
			'no stream named __substg1.0_0037001F sits in regular sectors',
		)
	})
})

describe('EMBEDDED_NAMES', () => {
	it('lists one naming case per source, ending at the fallback name', () => {
		expect(EMBEDDED_NAMES.map((row) => row[3])).toEqual([
			'long.msg',
			'SHORT.MSG',
			'Topic.msg',
			'Shown.msg',
			FALLBACK_ATTACHMENT_NAME,
		])
	})
})

describe('encodeNameString', () => {
	it('places a length-prefixed UTF-16LE name at the offset', () => {
		expect(Array.from(encodeNameString('ab', 1))).toEqual([0, 4, 0, 0, 0, 0x61, 0, 0x62, 0])
	})
})

describe('buildNameStorage', () => {
	it('writes a GUID, an entry, and a string stream, the kind bit set for a string name alone', () => {
		const storage = buildNameStorage([
			{ set: PSETID_APPOINTMENT, lid: 0x820d },
			{ set: PSETID_APPOINTMENT, name: 'x' },
			{ set: '00020386-0000-0000-c000-000000000046', name: 'yz' },
		])
		const [guids, entries, strings] = storage.children ?? []

		expect(storage.name).toBe('__nameid_version1.0')
		expect([guids?.name, entries?.name, strings?.name]).toEqual([
			'__substg1.0_00020102',
			'__substg1.0_00030102',
			'__substg1.0_00040102',
		])
		expect(
			[0, 16].map((offset) => readMicrosoftUUID(guids?.bytes ?? new Uint8Array(0), offset)),
		).toEqual([PSETID_APPOINTMENT, '00020386-0000-0000-c000-000000000046'])
		expect(Array.from(entries?.bytes ?? [])).toEqual([
			0x0d, 0x82, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0, 7, 0, 1, 0, 8, 0, 0, 0, 9, 0, 2, 0,
		])
		expect(Array.from(strings?.bytes ?? [])).toEqual([
			2, 0, 0, 0, 0x78, 0, 0, 0, 4, 0, 0, 0, 0x79, 0, 0x7a, 0,
		])
	})

	it('writes the string stream it is given in place of its own', () => {
		const strings = encodeNameString('n', 1)
		const storage = buildNameStorage([{ set: PSETID_APPOINTMENT, lid: 1 }], strings)

		expect(storage.children?.[2]?.bytes).toBe(strings)
	})
})

describe('buildBurnFile', () => {
	it('builds sibling embeddings under a root named-property storage of the declared sizes', () => {
		const bytes = buildBurnFile({ embeddings: 2, named: 10, empty: 3, body: 5, codepage: 1251 })
		const expected = buildMessageFile({
			properties: [[PROPERTY_TAGS.messageCodepage, encodeFixedValue(1251)]],
			attachments: [
				embedMessage({ streams: [[PROPERTY_TAGS.body, new Uint8Array(5)]] }),
				embedMessage({}),
			],
			nodes: [
				{
					name: '__nameid_version1.0',
					children: [
						{ name: '__substg1.0_00020102', bytes: new Uint8Array(0) },
						{ name: '__substg1.0_00030102', bytes: new Uint8Array(0) },
						{ name: '__substg1.0_00040102', bytes: new Uint8Array(10) },
						{ name: '__substg1.0_10000102', bytes: new Uint8Array(0) },
						{ name: '__substg1.0_10010102', bytes: new Uint8Array(0) },
						{ name: '__substg1.0_10020102', bytes: new Uint8Array(0) },
					],
				},
			],
		})

		expect(bytes).toStrictEqual(expected)
		expect(new MSG(bytes).chain.messages).toHaveLength(3)
	})

	it('adds a custom storage attachment holding the declared Contents bytes after the embeddings', () => {
		expect(buildBurnFile({ embeddings: 1, named: 0, empty: 0, storage: 7 })).toStrictEqual(
			buildMessageFile({
				attachments: [
					embedMessage({}),
					{
						properties: [[PROPERTY_TAGS.attachMethod, encodeFixedValue(6)]],
						object: { nodes: [{ name: 'Contents', bytes: new Uint8Array(7) }] },
					},
				],
				nodes: [buildNameStorage([], new Uint8Array(0))],
			}),
		)
	})

	it('embeds each message through its declared property stream length when the fixture declares one', () => {
		expect(
			buildBurnFile({ embeddings: 2, properties: 16, named: 0, empty: 0, body: 5 }),
		).toStrictEqual(
			buildMessageFile({
				attachments: [
					embedPropertyStream(new Uint8Array(16), [[PROPERTY_TAGS.body, new Uint8Array(5)]]),
					embedPropertyStream(new Uint8Array(16)),
				],
				nodes: [buildNameStorage([], new Uint8Array(0))],
			}),
		)
	})

	it('builds no body stream and no root codepage when the fixture declares neither', () => {
		expect(buildBurnFile({ embeddings: 1, named: 0, empty: 0 })).toStrictEqual(
			buildMessageFile({
				attachments: [embedMessage({})],
				nodes: [buildNameStorage([], new Uint8Array(0))],
			}),
		)
	})
})

describe('computeBurnVolume', () => {
	it('counts each burn record at 128 bytes beside the widened property stream, the copied strings, and the first body', () => {
		// 2 × (9 records × 128 + 32 + 10) + (128 + 5)
		expect(computeBurnVolume({ embeddings: 2, named: 10, empty: 3, body: 5 })).toBe(2521)
		// the codepage property adds 16 bytes to each property stream
		expect(computeBurnVolume({ embeddings: 2, named: 10, empty: 3, body: 5, codepage: 1251 })).toBe(
			2553,
		)
		expect(computeBurnVolume({ embeddings: 0, named: 10, empty: 3 })).toBe(0)
		// the custom storage burn: 3 records × 128 + a 24-byte property stream + 7 Contents bytes
		expect(computeBurnVolume({ embeddings: 0, named: 10, empty: 3, storage: 7 })).toBe(415)
	})

	it('widens a property stream shorter than the 24-byte header from 24 bytes and a longer one from its length', () => {
		const fixture = { embeddings: 2, named: 10, empty: 3, body: 5 }

		expect(
			[0, 16, 23, 24].map((properties) => computeBurnVolume({ ...fixture, properties })),
		).toEqual([2521, 2521, 2521, 2521])
		// 2 × (9 records × 128 + 40 + 8 + 10) + (128 + 5)
		expect(computeBurnVolume({ ...fixture, properties: 40 })).toBe(2553)
		// a 16-byte stream under a root codepage: 24 + 24 bytes per property stream
		expect(computeBurnVolume({ ...fixture, properties: 16, codepage: 1251 })).toBe(2553)
	})
})

describe('BURN_EDGES', () => {
	it.each(BURN_EDGES)(
		'pairs a file with %s at 64 times its length with a same-length file one byte over',
		(_, edge, over) => {
			const length = buildBurnFile(edge).length

			expect(computeBurnVolume(edge)).toBe(64 * length)
			expect(computeBurnVolume(over)).toBe(64 * length + 1)
			expect(buildBurnFile(over).length).toBe(length)
		},
	)
})
