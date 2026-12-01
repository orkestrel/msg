import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { captureError } from '@orkestrel/test'
import { readMatrix } from '@orkestrel/test/server'
import {
	FIXTURES_ROOT,
	MATRIX_DIRECTORY,
	MSG_AREAS,
	MSG_BOUNDARIES,
	MSG_CONDITIONS,
	MSG_INPUT_FORMS,
	MSG_SPOKEN_RULES,
	WORKSPACE_ROOT,
	appendMatrixConflict,
	buildMatrixSubjects,
	buildMsgSubject,
	collectMsgCases,
	dropMatrixRow,
	readFixture,
	replaceMatrixOutcome,
	replaceMatrixRow,
	replaceMatrixWhy,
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

describe('msg matrix server helpers', () => {
	it('exposes matrix directory paths and frozen msg catalogs', () => {
		expect(MATRIX_DIRECTORY).toContain('matrices')
		expect(MSG_AREAS.length).toBe(7)
		expect(MSG_INPUT_FORMS).toEqual(['raw', 'descriptor'])
		expect(MSG_BOUNDARIES).toEqual(['constructor', 'result', 'helper'])
		expect(MSG_CONDITIONS.length).toBe(32)
		expect(MSG_SPOKEN_RULES.length).toBe(2)
	})

	it('clones and updates matrix rows cleanly across drop, replace, conflict, and subject helpers', () => {
		const matrix = readMatrix(MATRIX_DIRECTORY, 'msg')
		const dropped = dropMatrixRow(matrix, 'msg-1')
		expect(dropped.rows.length).toBe(matrix.rows.length - 1)
		expect(() => dropMatrixRow(matrix, 'missing-id')).toThrow('Missing matrix row: missing-id')

		const replaced = replaceMatrixRow(matrix, 'msg-1', (row) => ({ ...row, why: 'Updated' }))
		expect(replaced.rows.find((row) => row.id === 'msg-1')?.why).toBe('Updated')
		expect(() => replaceMatrixRow(matrix, 'missing-id', (row) => row)).toThrow('Missing matrix row')

		const altered = replaceMatrixOutcome(matrix, 'msg-1', 'errorCode', 'MALFORMED')
		expect(
			altered.rows
				.find((row) => row.id === 'msg-1')
				?.outcomes.find((outcome) => outcome.key === 'errorCode')?.value,
		).toBe('MALFORMED')

		const updatedWhy = replaceMatrixWhy(matrix, 'msg-1', 'Custom rationale')
		expect(updatedWhy.rows.find((row) => row.id === 'msg-1')?.why).toBe('Custom rationale')

		const conflicted = appendMatrixConflict(matrix, 'msg-1', 'errorCode', 'MALFORMED')
		expect(conflicted.rows.length).toBe(matrix.rows.length + 1)
		expect(() => appendMatrixConflict(matrix, 'missing-id', 'errorCode', 'MALFORMED')).toThrow(
			'Missing matrix row',
		)

		expect(buildMatrixSubjects({ area: ['format', 'burn'], inputForm: ['raw'] })).toHaveLength(2)

		const defaultSubject = buildMsgSubject({ area: 'header', condition: 'hugeBatCount' })
		expect(defaultSubject.area).toBe('header')
		expect(defaultSubject.inputForm).toBe('na')
	})

	it('collects real msg parser, burner, and MIME observation cases', () => {
		const cases = collectMsgCases()
		expect(cases.length).toBe(32)
	})
})
