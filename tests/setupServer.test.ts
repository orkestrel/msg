import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import {
	captureError,
	describeMatrixFinding,
	dropMatrixRow,
	replaceMatrixOutcome,
	scanMatrix,
	scanMatrixCases,
	scanMatrixIdle,
	scanMatrixTransitions,
	scanMatrixUnlisted,
} from '@orkestrel/test'
import { readMatrix } from '@orkestrel/test/server'
import {
	MSG,
	RTF_COMPRESSED_MAGIC,
	RTF_MAX_DEPTH,
	RTF_UNCOMPRESSED_MAGIC,
	decompressRTF,
} from '@src/core'
import {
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
	it('exposes the msg condition catalog', () => {
		expect(MSG_CONDITIONS.length).toBe(32)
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
		expect(cases.length).toBe(32)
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
	const matrix = readMatrix(MATRIX_DIRECTORY, 'rtf')
	const cases = collectRTFCases()
	const subjects = cases.map(({ subject }) => subject)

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

	it('reads rtf.md as a sound, complete, and deterministic transition table', () => {
		expect(scanMatrix(matrix).map(describeMatrixFinding)).toEqual([])
		expect(
			scanMatrixTransitions(matrix, {
				states: RTF_LEXER_STATES,
				events: Object.keys(RTF_LEXER_EVENTS),
				initial: ['text'],
				terminal: ['end', 'refused'],
				guards: Object.keys(RTF_LEXER_DEPTHS).map((depth) => ({ depth })),
			}).map(describeMatrixFinding),
		).toEqual([])
		expect(scanMatrixUnlisted(matrix, 'from', RTF_LEXER_STATES).map(describeMatrixFinding)).toEqual(
			[],
		)
		expect(
			scanMatrixUnlisted(matrix, 'event', Object.keys(RTF_LEXER_EVENTS)).map(describeMatrixFinding),
		).toEqual([])
		expect(
			scanMatrixUnlisted(matrix, 'depth', Object.keys(RTF_LEXER_DEPTHS)).map(describeMatrixFinding),
		).toEqual([])
	})

	it('proves every cell of rtf.md against extractRTFHTML with no idle row', () => {
		expect(scanMatrixCases(matrix, cases, 'ruled').map(describeMatrixFinding)).toEqual([])
		expect(scanMatrixIdle(matrix, subjects, 'ruled').map(describeMatrixFinding)).toEqual([])
	})

	it('catches a dropped row and a changed outcome (controls)', () => {
		expect(scanMatrixCases(dropMatrixRow(matrix, 'rtf-13'), cases, 'ruled').length).toBeGreaterThan(
			0,
		)
		expect(
			scanMatrixCases(replaceMatrixOutcome(matrix, 'rtf-24', 'output', 'byte'), cases, 'ruled')
				.length,
		).toBeGreaterThan(0)
		expect(
			scanMatrixCases(replaceMatrixOutcome(matrix, 'rtf-5', 'to', 'text'), cases, 'ruled').length,
		).toBeGreaterThan(0)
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
