import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { captureError, requireValue } from '@orkestrel/test'
import {
	FALLBACK_ATTACHMENT_NAME,
	MSG,
	MSG_CATEGORY_DIRECTORY,
	MSG_CATEGORY_DOCUMENT,
	MSG_FIELD_TYPES,
	MSG_FILE_HEADER,
	MSG_PIDLIDS,
	RTF_COMPRESSED_MAGIC,
	RTF_MAX_DEPTH,
	RTF_UNCOMPRESSED_MAGIC,
	decompressRTF,
	extractRTFHTML,
	fileTimeToUTCString,
	isMSGError,
	matchesMSG,
	parseMIMEPart,
	readMicrosoftUUID,
} from '@src/core'
import { asciiBytes, patchBytes } from './setup.js'
import {
	BURN_EDGES,
	CENSUS_BLOCK_SEEDS,
	CENSUS_BODY_LINES,
	CENSUS_CALLS,
	CENSUS_DEPTHS,
	CENSUS_HEADER_FIELDS,
	CENSUS_HEADER_LINES,
	CENSUS_NAMED_RECORDS,
	CENSUS_NESTED_EML,
	CENSUS_RECORD_FIELDS,
	CENSUS_REFUSALS,
	CENSUS_SEEDS,
	CENSUS_WORDS,
	RTF_DRAW_LITERALS,
	RTF_DRAW_WORDS,
	SCALE_MSG_FAMILIES,
	SCALE_PATCHES,
	VOLUME_BUILDERS,
	buildCensusMessage,
	buildExpandingRTF,
	buildHeaderBlockEML,
	buildLineFeedBoundaryEML,
	buildPairsFile,
	buildRTFDocument,
	buildReachedFile,
	buildStreamMessage,
	collectCensusOutcomes,
	collectCensusSources,
	collectChainSectors,
	collectDirectoryOffsets,
	collectDirectoryRecords,
	collectFATSectors,
	drawCensusInput,
	drawRTFDocument,
	driveEveryCall,
	encodeRepeated,
	formCensusInput,
	mutateCensusEML,
	mutateCensusMSG,
	pickCensusItem,
	readRecordName,
	readScaleBase,
	tallyCensusOutcomes,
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

		expect(matchesMSG(bytes)).toBe(true)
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
		expect(Array.from(bytes.subarray(0, MSG_FILE_HEADER.length))).toEqual(MSG_FILE_HEADER)
		expect(matchesMSG(bytes)).toBe(false)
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

describe('CENSUS_CALLS', () => {
	it('names each public call the census drives, every refusal among them', () => {
		expect(CENSUS_CALLS).toEqual([
			'construct',
			'create',
			'chain',
			'fields',
			'attachment(i)',
			'attachment(past)',
			'burn',
			'renderMessageHTML',
			'renderMessageText',
			'parseMIMEPart',
			'extractMessage',
			'collectMessages',
		])
		expect(CENSUS_REFUSALS.filter((call) => !CENSUS_CALLS.includes(call))).toEqual([])
	})
})

describe('CENSUS_REFUSALS', () => {
	it('names the calls whose refusal the census inputs reach', () => {
		expect(CENSUS_REFUSALS).toEqual([
			'construct',
			'create',
			'attachment(i)',
			'attachment(past)',
			'burn',
			'parseMIMEPart',
		])
	})
})

describe('CENSUS_SEEDS', () => {
	it('counts a positive whole number of seeds', () => {
		expect(Number.isSafeInteger(CENSUS_SEEDS) && CENSUS_SEEDS > 0).toBe(true)
	})
})

describe('CENSUS_BLOCK_SEEDS', () => {
	it('splits the gated seeds into whole blocks', () => {
		expect(Number.isSafeInteger(CENSUS_BLOCK_SEEDS) && CENSUS_BLOCK_SEEDS > 0).toBe(true)
		expect(CENSUS_SEEDS % CENSUS_BLOCK_SEEDS).toBe(0)
	})
})

describe('CENSUS_DEPTHS', () => {
	it('lists malformed depths parseMIMEPart refuses with RANGE and one past MIME_MAX_DEPTH it refuses with CYCLE', () => {
		const bytes = asciiBytes('Subject: Figures\r\n\r\nBody')

		expect(parseMIMEPart(bytes, 0).body.length).toBe(4)
		expect(
			CENSUS_DEPTHS.map((depth) => {
				const thrown = captureError(() => parseMIMEPart(bytes, depth))
				return isMSGError(thrown) && thrown.code
			}),
		).toEqual(['RANGE', 'RANGE', 'RANGE', 'CYCLE'])
	})
})

describe('CENSUS_WORDS', () => {
	it('lists unsigned 32-bit values, the signed edge and the chain marks among them', () => {
		expect(
			CENSUS_WORDS.filter((word) => !(Number.isSafeInteger(word) && word >= 0 && word < 2 ** 32)),
		).toEqual([])
		expect(
			[0x7fffffff, 0x80000000, 0xfffffffe, 0xffffffff].filter(
				(word) => !CENSUS_WORDS.includes(word),
			),
		).toEqual([])
	})
})

describe('CENSUS_RECORD_FIELDS', () => {
	it('lists only the name length, category, sibling, child, start, and size offsets of a directory record', () => {
		expect([...new Set(CENSUS_RECORD_FIELDS)].sort((left, right) => left - right)).toEqual([
			0x40, 0x42, 0x44, 0x48, 0x4c, 0x74, 0x78,
		])
	})
})

describe('CENSUS_HEADER_FIELDS', () => {
	it('lists offsets from the sector shift through the second header DIFAT slot', () => {
		expect(CENSUS_HEADER_FIELDS.filter((field) => field < 0x1e || field > 0x50)).toEqual([])
	})
})

describe('CENSUS_NAMED_RECORDS', () => {
	it('matches the property, embedding, attachment, recipient, and name-map records', () => {
		expect(
			[
				'__properties_version1.0',
				'__substg1.0_3701000D',
				'__attach_version1.0_#00000000',
				'__recip_version1.0_#00000000',
				'__nameid_version1.0',
				'Root Entry',
				'__substg1.0_00020102',
				'__substg1.0_0037001F',
			].map((name) => CENSUS_NAMED_RECORDS.test(name)),
		).toEqual([true, true, true, true, true, true, true, false])
	})
})

describe('CENSUS_HEADER_LINES', () => {
	it('lists single header lines that each open with a field name and a colon', () => {
		expect(
			CENSUS_HEADER_LINES.filter((line) => !/^[A-Za-z-]+: /u.test(line) || line.includes('\n')),
		).toEqual([])
	})
})

describe('CENSUS_BODY_LINES', () => {
	it('lists body lines that each hold no line feed', () => {
		expect(CENSUS_BODY_LINES.filter((line) => line.includes('\n'))).toEqual([])
		expect(CENSUS_BODY_LINES).toContain('--outer--')
	})
})

describe('CENSUS_NESTED_EML', () => {
	it('parses into the alternative pair, the enclosed message, and the digest it describes', () => {
		const part = parseMIMEPart(asciiBytes(CENSUS_NESTED_EML))

		expect(part.parts.map((child) => child.headers.get('content-type')?.value)).toEqual([
			'multipart/alternative',
			'message/rfc822',
			'multipart/digest',
		])
		expect(
			new MSG({ bytes: asciiBytes(CENSUS_NESTED_EML), name: 'message.eml' }).chain.messages.map(
				(message) => message.subject,
			),
		).toEqual(['Quarterly figures', 'Inner'])
	})
})

describe('pickCensusItem', () => {
	it('picks the member the random source indexes and refuses an empty list', () => {
		expect([0, 0.5, 0.999].map((roll) => pickCensusItem(() => roll, ['a', 'b', 'c']))).toEqual([
			'a',
			'b',
			'c',
		])
		expect(captureError(() => pickCensusItem(() => 0, []))).toBeInstanceOf(Error)
	})
})

describe('collectChainSectors', () => {
	it('follows the FAT links from the start sector through the limit and stops at a mark', () => {
		const bytes = buildChainFile([
			[0, 1],
			[1, 2],
		])

		expect(collectChainSectors(bytes, 0, 10)).toEqual([0, 1, 2])
		expect(collectChainSectors(bytes, 0, 2)).toEqual([0, 1])
		expect(collectChainSectors(bytes, -2, 10)).toEqual([])
	})
})

describe('collectFATSectors', () => {
	it('lists the header FAT slots, then the DIFAT chain, each sector marked as a FAT sector', () => {
		const bytes = requireValue(SCALE_MSG_FAMILIES.bigstream)(1800)
		const view = new DataView(bytes.buffer)
		const fat = collectFATSectors(bytes)
		const marks = fat.map((sector) => {
			const table = fat[Math.floor(sector / 128)] ?? 0
			return view.getInt32((table + 1) * 512 + 4 * (sector % 128), true)
		})

		expect(view.getInt32(0x48, true)).toBe(1)
		expect(fat).toHaveLength(view.getInt32(0x2c, true))
		expect(fat.length).toBeGreaterThan(109)
		expect(new Set(marks)).toEqual(new Set([-3]))
		expect(collectFATSectors(buildChainFile([]))).toEqual([0])
	})
})

describe('collectDirectoryOffsets', () => {
	it('lists every record of the directory chain, empty records included, at its index', () => {
		const bytes = buildStreamMessage('__substg1.0_1000001E', asciiBytes('Body'))
		const offsets = collectDirectoryOffsets(bytes)

		expect(offsets.length % 4).toBe(0)
		expect(offsets.slice(0, 4).map((offset) => readRecordName(bytes, offset))).toEqual([
			'Root Entry',
			'__properties_version1.0',
			'__substg1.0_1000001E',
			'',
		])
	})
})

describe('collectDirectoryRecords', () => {
	it('lists each record of the directory chain with a category, in record order', () => {
		const bytes = buildStreamMessage('__substg1.0_1000001E', asciiBytes('Body'))

		expect(collectDirectoryRecords(bytes).map((offset) => readRecordName(bytes, offset))).toEqual([
			'Root Entry',
			'__properties_version1.0',
			'__substg1.0_1000001E',
		])
	})
})

describe('readRecordName', () => {
	it('reads the UTF-16 name cut at the record name length, without its terminator', () => {
		const bytes = buildStreamMessage('__substg1.0_1000001E', asciiBytes('Body'))
		const root = requireValue(collectDirectoryRecords(bytes)[0])

		expect(readRecordName(bytes, root)).toBe('Root Entry')
		expect(readRecordName(patchBytes(bytes, [[root + 0x40, 6]]), root)).toBe('Ro')
	})
})

describe('buildCensusMessage', () => {
	it('builds a file whose embeddings each parse, the third over a 16-byte property stream', () => {
		const message = new MSG(buildCensusMessage())
		const embedded = [0, 1, 2].map((index) => new MSG(message.attachment(index).bytes))

		expect(message.chain.messages[0]?.subject).toBe('Root')
		expect(message.fields?.attachments?.map((attachment) => attachment.embedded === true)).toEqual([
			true,
			true,
			true,
			false,
		])
		expect(embedded.map((each) => each.chain.messages[0]?.subject)).toEqual([
			'First',
			'Second',
			'Short',
		])
		expect(message.attachment(3).bytes.length).toBe(300)
	})
})

describe('collectCensusSources', () => {
	it('collects the four fixtures, the crafted file, and the two .eml seeds with their records', () => {
		const sources = collectCensusSources()

		expect(sources.map((source) => [source.name, source.format])).toEqual([
			['attachmentFiles.msg', 'msg'],
			['msgInMsg.msg', 'msg'],
			['test.msg', 'msg'],
			['unicode1.msg', 'msg'],
			['census.msg', 'msg'],
			['related.eml', 'eml'],
			['nested.eml', 'eml'],
		])
		expect(
			sources.map((source) =>
				source.format === 'msg'
					? readRecordName(source.bytes, requireValue(source.records[0]))
					: source.records.length,
			),
		).toEqual(['Root Entry', 'Root Entry', 'Root Entry', 'Root Entry', 'Root Entry', 0, 0])
	})
})

describe('mutateCensusMSG', () => {
	it('applies the header round the random source selects at each of its rounds', () => {
		const source = requireValue(collectCensusSources()[2])
		const mutated = mutateCensusMSG(() => 0.55, source)

		expect(mutated.mutation).toBe('header+0x40=128 header+0x40=128')
		expect(Array.from(mutated.bytes.subarray(0x40, 0x44))).toEqual([128, 0, 0, 0])
		expect(mutated.bytes.length).toBe(source.bytes.length)
	})

	it('cuts the copy at the shortest cut its rounds draw', () => {
		const source = requireValue(collectCensusSources()[2])
		const cut = Math.floor(0.99 * source.bytes.length)

		expect(mutateCensusMSG(() => 0.99, source)).toEqual({
			bytes: source.bytes.slice(0, cut),
			mutation: `truncate@${cut} truncate@${cut} truncate@${cut}`,
		})
	})
})

describe('mutateCensusEML', () => {
	it('inserts the body line the random source selects at each of its rounds', () => {
		const source = requireValue(collectCensusSources()[6])
		const mutated = Buffer.from(mutateCensusEML(() => 0.4, source).bytes).toString('latin1')

		expect(mutated.split('\r\n').filter((line) => line === '--outer  \t')).toHaveLength(2)
		expect(mutated.length).toBe(CENSUS_NESTED_EML.length + 2 * '--outer  \t\r\n'.length)
	})
})

describe('formCensusInput', () => {
	it('builds each form the random source selects', () => {
		const bytes = readFixture('test.msg')
		const forms = [0, 0.6, 0.7, 0.8, 0.9, 0.95, 0.99].map((roll) =>
			formCensusInput(() => roll, bytes, 'msg'),
		)
		const views = forms.map(({ input }) => (input instanceof Uint8Array ? input : undefined))

		expect(forms.map(({ form }) => form)).toEqual([
			'plain',
			'offset',
			'buffer',
			'arraybuffer',
			'resized',
			'detached',
			'shrunk',
		])
		expect(views.map((view) => view?.byteLength)).toEqual([
			bytes.length,
			bytes.length,
			bytes.length,
			undefined,
			0,
			0,
			bytes.length,
		])
		expect([views[1]?.byteOffset, Buffer.isBuffer(views[2]), views[5]?.buffer.byteLength]).toEqual([
			37,
			true,
			0,
		])
		forms[6]?.release?.()
		expect(views[6]?.byteLength).toBe(0)
	})

	it('wraps an .eml view in an input named message.eml', () => {
		const bytes = asciiBytes('Subject: Figures\r\n\r\nBody')

		expect(formCensusInput(() => 0, bytes, 'eml').input).toEqual({ bytes, name: 'message.eml' })
	})
})

describe('drawCensusInput', () => {
	it('draws the same input from the same seed and both formats across seeds', () => {
		const sources = collectCensusSources()
		const first = drawCensusInput(sources, 7)
		const again = drawCensusInput(sources, 7)
		const formats = new Set(
			Array.from({ length: 40 }, (_, index) => drawCensusInput(sources, index + 1).format),
		)

		expect([again.source, again.mutation, again.form, again.depth]).toEqual([
			first.source,
			first.mutation,
			first.form,
			first.depth,
		])
		expect(again.bytes).toEqual(first.bytes)
		expect(formats).toEqual(new Set(['msg', 'eml']))
	})
})

describe('collectCensusOutcomes', () => {
	it('records each call on an intact .msg and refuses a view its resized buffer leaves out', () => {
		const bytes = readFixture('test.msg')
		const base = {
			seed: 0,
			source: 'test.msg',
			format: 'msg',
			mutation: '',
			bytes,
			depth: 0,
		} as const
		const intact = collectCensusOutcomes({ ...base, form: 'plain', input: bytes })
		const resized = collectCensusOutcomes({ ...base, ...formCensusInput(() => 0.9, bytes, 'msg') })

		expect(
			intact.filter((outcome) => outcome.verdict !== 'returned').map((outcome) => outcome.call),
		).toEqual(['attachment(past)'])
		expect(new Set(intact.map((outcome) => outcome.call))).toEqual(
			new Set([
				'construct',
				'create',
				'chain',
				'fields',
				'attachment(i)',
				'attachment(past)',
				'burn',
				'renderMessageHTML',
				'renderMessageText',
			]),
		)
		expect(resized.map((outcome) => [outcome.call, outcome.verdict, outcome.detail])).toEqual([
			['construct', 'refused', 'RANGE'],
			['create', 'refused', 'RANGE'],
		])
	})

	it('drives parseMIMEPart, extractMessage, and collectMessages on an .eml', () => {
		const bytes = asciiBytes('Subject: Figures\r\n\r\nBody')
		const outcomes = collectCensusOutcomes({
			seed: 0,
			source: 'message.eml',
			format: 'eml',
			mutation: '',
			form: 'plain',
			bytes,
			input: { bytes, name: 'message.eml' },
			depth: -1,
		})

		expect(
			outcomes
				.filter((outcome) => outcome.call === 'parseMIMEPart')
				.map((outcome) => outcome.detail),
		).toEqual(['RANGE'])
		expect(outcomes.some((outcome) => outcome.call === 'extractMessage')).toBe(false)
	})
})

describe('tallyCensusOutcomes', () => {
	it('counts each call by verdict with a row for every census call', () => {
		const outcome = { seed: 1, format: 'msg', form: 'plain', level: 0, detail: '' } as const
		const tally = tallyCensusOutcomes([
			{ ...outcome, call: 'burn', verdict: 'returned' },
			{ ...outcome, call: 'burn', verdict: 'refused' },
			{ ...outcome, call: 'burn', verdict: 'refused' },
			{ ...outcome, call: 'chain', verdict: 'thrown' },
		])

		expect([...tally.keys()]).toEqual(CENSUS_CALLS)
		expect([tally.get('burn'), tally.get('chain'), tally.get('create')]).toEqual([
			{ returned: 1, refused: 2, thrown: 0 },
			{ returned: 0, refused: 0, thrown: 1 },
			{ returned: 0, refused: 0, thrown: 0 },
		])
	})
})

describe('encodeRepeated', () => {
	it('encodes the head, each unit, and the tail as UTF-8 in one buffer', () => {
		expect(new TextDecoder().decode(encodeRepeated('<', 3, (index) => `é${index}`, '>'))).toBe(
			'<é0é1é2>',
		)
		expect(encodeRepeated('', 0, () => 'x', '')).toEqual(new Uint8Array(0))
	})
})

describe('buildStreamMessage', () => {
	it('builds a .msg whose root holds the named stream the parser reads', () => {
		expect(
			new MSG(buildStreamMessage('__substg1.0_1000001E', asciiBytes('Body'))).chain.messages[0]
				?.text,
		).toBe('Body')
	})
})

describe('buildExpandingRTF', () => {
	it('builds an LZFu body that decompresses to the raw size rounded up to 17', () => {
		expect(
			[1, 17, 136, 137, 1000].map((raw) => decompressRTF(buildExpandingRTF(raw))?.length),
		).toEqual([17, 17, 136, 153, 1003])
	})
})

describe('VOLUME_BUILDERS', () => {
	it('builds each volume mode the census records cite', () => {
		expect(Object.keys(VOLUME_BUILDERS).sort()).toEqual([
			'eml-ids',
			'eml-label',
			'eml-lines',
			'eml-names',
			'eml-params',
			'eml-parts',
			'eml-sections',
			'eml-utf16',
			'eml-word',
			'eml-words',
			'msg-fonts',
			'msg-groups',
			'msg-nameid',
			'msg-props',
			'msg-rtf',
			'msg-string8',
			'msg-unicode',
		])
	})

	it.each([
		['eml-names', 'headers', 5],
		['eml-params', 'params', 4],
		['eml-sections', 'joined', 4],
		['eml-ids', 'attachments', 4],
		['eml-lines', 'headers', 1],
		['eml-word', 'subject', 4],
		['eml-label', 'subject', 1],
		['eml-words', 'subject', 4],
		['eml-parts', 'parts', 4],
		['eml-utf16', 'text', 2],
		['msg-string8', 'text', 4],
		['msg-unicode', 'text', 2],
		['msg-rtf', 'decompressed', 17],
		['msg-fonts', 'html', 3],
		['msg-groups', 'html', 3],
	])('builds %s at 4 units with %s reading %i', (mode, _, expected) => {
		const input = requireValue(VOLUME_BUILDERS[mode])(4)
		const part =
			input instanceof Uint8Array || input instanceof ArrayBuffer
				? undefined
				: parseMIMEPart(input.bytes)
		const type = part?.headers.get('content-type')
		const instance = new MSG(input)
		const message = instance.chain.messages[0]
		const rtf = instance.fields?.compressedRTF
		const readings: Readonly<Record<string, number | undefined>> = {
			'eml-names': part?.headers.size,
			'eml-params': type?.params.size,
			'eml-sections': type?.params.get('p')?.length,
			'eml-ids': message?.attachments.length,
			'eml-lines': part?.headers.size,
			'eml-word': message?.subject.length,
			'eml-label': message?.subject.length,
			'eml-words': message?.subject.length,
			'eml-parts': part?.parts.length,
			'eml-utf16': message?.text === '慡慡' ? message.text.length : undefined,
			'msg-string8': message?.text.length,
			'msg-unicode': message?.text.length,
			'msg-rtf': rtf === undefined ? undefined : decompressRTF(rtf)?.length,
			'msg-fonts': message?.html.length,
			'msg-groups': message?.html.length,
		}

		expect(readings[mode]).toBe(expected)
	})

	it('builds msg-props and msg-nameid streams of 16 and 8 bytes per unit that construct', () => {
		const read = ['msg-props', 'msg-nameid'].map((mode) => {
			const input = requireValue(VOLUME_BUILDERS[mode])(4)
			const bytes = input instanceof Uint8Array ? input : new Uint8Array(0)
			const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
			return {
				constructed: new MSG(input).fields !== undefined,
				sizes: collectDirectoryRecords(bytes)
					.slice(1)
					.map((offset) => view.getUint32(offset + 0x78, true)),
			}
		})

		// msg-props at 134,217,728 units is the 2,147,483,680-byte stream: 32 + 16 bytes per record
		expect(read).toEqual([
			{ constructed: true, sizes: [32 + 16 * 4] },
			{ constructed: true, sizes: [32, 0, 0, 8 * 4] },
		])
	})
})

describe('buildReachedFile', () => {
	it('builds a root storage of empty streams named by index in base 36', () => {
		const bytes = buildReachedFile(37)
		const names = collectDirectoryRecords(bytes).map((offset) => readRecordName(bytes, offset))

		expect(names).toHaveLength(38)
		expect([names[0], names[1], names[37]]).toEqual(['Root Entry', '0', '10'])
		expect(new MSG(bytes).chain.messages).toHaveLength(1)
	})
})

describe('buildPairsFile', () => {
	it('repeats PidTagMessageFlags in the root property stream, record i holding i', () => {
		const bytes = buildPairsFile(3)
		const offset = requireValue(collectDirectoryRecords(bytes)[1])
		const stream = new MSG(bytes).fields

		expect(readRecordName(bytes, offset)).toBe('__properties_version1.0')
		expect(new DataView(bytes.buffer).getUint32(offset + 0x78, true)).toBe(32 + 3 * 16)
		expect(stream?.messageFlags).toBe(2)
	})
})

describe('RTF_DRAW_WORDS', () => {
	it('lists control words and control symbols, each opening with a backslash', () => {
		expect(RTF_DRAW_WORDS.filter((word) => !word.startsWith('\\'))).toEqual([])
	})
})

describe('RTF_DRAW_LITERALS', () => {
	it('lists literal runs of single bytes', () => {
		expect(
			RTF_DRAW_LITERALS.filter((literal) =>
				Array.from(literal).some((character) => character.charCodeAt(0) > 0xff),
			),
		).toEqual([])
	})
})

describe('drawRTFDocument', () => {
	it('draws the same document from the same seed, most under the encapsulating head', () => {
		const documents = Array.from({ length: 100 }, (_, index) => drawRTFDocument(index + 1))
		const head = asciiBytes('{\\rtf1\\ansi\\fromhtml1 ')
		const headed = documents.filter((bytes) => head.every((byte, index) => bytes[index] === byte))

		expect(drawRTFDocument(3)).toEqual(documents[2])
		expect(headed.length).toBeGreaterThan(50)
		expect(headed.length).toBeLessThan(100)
		expect(
			documents.map((bytes) => {
				const framed = frameCompressedRTF(bytes, bytes.length, RTF_UNCOMPRESSED_MAGIC)
				return decompressRTF(framed)?.length === bytes.length
			}),
		).not.toContain(false)
	})
})

describe('buildHeaderBlockEML', () => {
	it('builds an .eml whose header block holds exactly the given byte count', () => {
		const bytes = buildHeaderBlockEML(40)
		const text = Buffer.from(bytes).toString('latin1')

		expect(text.indexOf('\r\n\r\n') + 2).toBe(40)
		expect(parseMIMEPart(bytes).headers.get('subject')?.value).toBe('a'.repeat(29))
	})
})

describe('buildRTFDocument', () => {
	it('builds an RTF document of exactly the given length that encapsulates <p>', () => {
		expect([34, 100].map((length) => buildRTFDocument(length).length)).toEqual([34, 100])
		expect(extractRTFHTML(buildRTFDocument(100))).toBe('<p>')
	})
})

describe('SCALE_MSG_FAMILIES', () => {
	it.each([
		['attachments', 16, 3, 0, 1],
		['embedded', 22, 3, 0, 4],
		['recipients', 16, 0, 3, 1],
		['streams', 7, 0, 0, 1],
		['named', 11, 0, 0, 1],
		['wide', 14, 0, 0, 1],
		['bigstream', 5, 0, 0, 1],
		['ministreams', 7, 0, 0, 1],
		['rtf', 5, 0, 0, 1],
		['rtfLongWord', 5, 0, 0, 1],
		['rtfGroups', 5, 0, 0, 1],
	])(
		'builds %s at 3 units with %i records, %i attachments, %i recipients, and %i messages',
		(family, records, attachments, recipients, messages) => {
			const bytes = requireValue(SCALE_MSG_FAMILIES[family])(3)
			const instance = new MSG(bytes)

			expect([
				collectDirectoryRecords(bytes).length,
				instance.fields?.attachments?.length ?? 0,
				instance.fields?.recipients?.length ?? 0,
				instance.chain.messages.length,
			]).toEqual([records, attachments, recipients, messages])
			expect(driveEveryCall(bytes, 'msg')).toEqual([])
		},
	)

	it('builds the RTF bodies whose HTML grows with the unit count', () => {
		const html = ['rtf', 'rtfLongWord', 'rtfGroups'].map(
			(family) => new MSG(requireValue(SCALE_MSG_FAMILIES[family])(3)).chain.messages[0]?.html,
		)

		expect(html).toEqual([
			'<p>cell\r\n<p>cell\r\n<p>cell\r\n',
			'<p>text\r\n',
			'<b><b><b>x<i><i><i>',
		])
		expect(
			new MSG(requireValue(SCALE_MSG_FAMILIES.bigstream)(3)).chain.messages[0]?.html,
		).toHaveLength(3 * 4096)
	})
})

describe('SCALE_PATCHES', () => {
	it('names the five pointer rules, each patch of the wide family constructing or refused with CYCLE', () => {
		const wide = requireValue(SCALE_MSG_FAMILIES.wide)(3)

		expect(Object.keys(SCALE_PATCHES)).toEqual([
			'none',
			'rightList',
			'leftList',
			'shareChild',
			'innerLists',
		])
		expect(
			Object.values(SCALE_PATCHES).map((patch) => {
				const bytes = patch(wide)
				const thrown = captureError(() => new MSG(bytes))
				return [isMSGError(thrown) ? thrown.code : 'returned', driveEveryCall(bytes, 'msg')]
			}),
		).toEqual([
			['returned', []],
			['returned', []],
			['returned', []],
			['CYCLE', []],
			['returned', []],
		])
	})

	it('links the root children through next or previous alone under the list rules', () => {
		const wide = requireValue(SCALE_MSG_FAMILIES.wide)(3)
		const walk = (['rightList', 'leftList'] as const).map((patch) => {
			const bytes = requireValue(SCALE_PATCHES[patch])(wide)
			const offsets = collectDirectoryOffsets(bytes)
			const view = new DataView(bytes.buffer)
			const field = patch === 'rightList' ? 0x48 : 0x44
			return Array.from({ length: 7 }).reduce<{
				readonly index: number
				readonly names: readonly string[]
			}>(
				(state) => {
					const offset = offsets[state.index] ?? 0
					return {
						index: view.getInt32(offset + field, true),
						names: [...state.names, readRecordName(bytes, offset)],
					}
				},
				{ index: view.getInt32((offsets[0] ?? 0) + 0x4c, true), names: [] },
			)
		})

		expect(walk.map((state) => state.index)).toEqual([-1, -1])
		expect(walk[0]?.names).toEqual([
			'F0',
			'F1',
			'F2',
			'F3',
			'__substg1.0_0037001F',
			'__substg1.0_1000001F',
			'__properties_version1.0',
		])
		expect(walk[1]?.names).toEqual(walk[0]?.names.toReversed())
	})

	it('points every storage at the first storage child under shareChild, and lists each storage under innerLists', () => {
		const wide = requireValue(SCALE_MSG_FAMILIES.wide)(3)
		const children = ['shareChild', 'innerLists'].map((patch) => {
			const bytes = requireValue(SCALE_PATCHES[patch])(wide)
			const view = new DataView(bytes.buffer)
			return collectDirectoryRecords(bytes)
				.filter((offset) => bytes[offset + 0x42] === 1)
				.map((offset) => view.getInt32(offset + 0x4c, true))
		})

		expect(new Set(children[0])).toEqual(new Set([6]))
		expect(children[1]).toEqual([5, 9, 11, 13])
		expect(SCALE_PATCHES.none?.(wide)).toBe(wide)
	})
})

describe('readScaleBase', () => {
	it('reads the base count of each family under each pointer rule', () => {
		expect(
			[
				['bigstream', 'rightList'],
				['rtf', 'none'],
				['attachments', 'innerLists'],
				['attachments', 'leftList'],
				['attachments', 'shareChild'],
				['wide', 'none'],
			].map(([family, patch]) => readScaleBase(family ?? '', patch ?? '')),
		).toEqual([32, 1000, 4096, 4096, 512, 512])
	})
})

describe('buildLineFeedBoundaryEML', () => {
	it('builds a boundary of percent-encoded line feeds over a body of dash lines', () => {
		const bytes = buildLineFeedBoundaryEML(2)

		expect(Buffer.from(bytes).toString('latin1')).toBe(
			"Content-Type: multipart/mixed; boundary*=utf-8''%0A--%0A--Z\r\n\r\n--\n--\n",
		)
		expect(parseMIMEPart(bytes).headers.get('content-type')?.params.get('boundary')).toBe(
			'\n--\n--Z',
		)
		expect(driveEveryCall({ bytes, name: 'message.eml' }, 'eml')).toEqual([])
	})
})

describe('driveEveryCall', () => {
	it('returns no throw for an intact file or for one the constructor refuses', () => {
		const bytes = readFixture('test.msg')

		expect(driveEveryCall(bytes, 'msg')).toEqual([])
		expect(driveEveryCall(new Uint8Array(3), 'msg')).toEqual([])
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
