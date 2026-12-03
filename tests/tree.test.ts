import {
	appendMatrixConflict,
	describeMatrixFinding,
	dropMatrixRow,
	filterMatrixDistinct,
	replaceMatrixOutcome,
	replaceMatrixWhy,
	scanMatrix,
	scanMatrixCases,
	scanMatrixIdle,
	scanMatrixSpoken,
	scanMatrixUnlisted,
} from '@orkestrel/test'
import { listMatrices, readMatrix } from '@orkestrel/test/server'
import { describe, expect, it } from 'vitest'
import {
	MATRIX_DIRECTORY,
	MSG_AREAS,
	MSG_BOUNDARIES,
	MSG_CONDITIONS,
	MSG_INPUT_FORMS,
	MSG_SPOKEN_RULES,
	buildMsgSubject,
	collectMsgCases,
} from './setupServer.js'

describe('the msg decision matrix', () => {
	const matrix = readMatrix(MATRIX_DIRECTORY, 'msg')

	it('registers msg.md as a structurally sound conflict-free matrix', () => {
		expect(listMatrices(MATRIX_DIRECTORY)).toEqual(['msg', 'rtf'])
		expect(scanMatrix(matrix).map(describeMatrixFinding)).toEqual([])
	})

	it('covers every declared area, input form, boundary, and condition catalog', () => {
		expect(scanMatrixUnlisted(matrix, 'area', MSG_AREAS).map(describeMatrixFinding)).toEqual([])
		expect(
			scanMatrixUnlisted(matrix, 'inputForm', MSG_INPUT_FORMS).map(describeMatrixFinding),
		).toEqual([])
		expect(
			scanMatrixUnlisted(matrix, 'boundary', MSG_BOUNDARIES).map(describeMatrixFinding),
		).toEqual([])
		expect(
			scanMatrixUnlisted(matrix, 'condition', MSG_CONDITIONS).map(describeMatrixFinding),
		).toEqual([])
	})

	it('matches real msg parser, CFB burner, and MIME behavior with zero idle rows', () => {
		const cases = filterMatrixDistinct(collectMsgCases())
		const subjects = cases.map(({ subject }) => subject)

		expect(cases.length).toBe(32)
		expect(scanMatrixCases(matrix, cases, 'ruled').map(describeMatrixFinding)).toEqual([])
		expect(scanMatrixIdle(matrix, subjects, 'ruled').map(describeMatrixFinding)).toEqual([])
	})

	it('grounds every spoken rationale concept in its matching condition column', () => {
		expect(scanMatrixSpoken(matrix, MSG_SPOKEN_RULES).map(describeMatrixFinding)).toEqual([])
	})

	it('catches dropped rows, conflicting outcomes, unlisted entries, idle rows, and ungrounded prose (controls)', () => {
		const cases = filterMatrixDistinct(collectMsgCases())
		const subjects = cases.map(({ subject }) => subject)

		expect(scanMatrixCases(dropMatrixRow(matrix, 'msg-1'), cases, 'ruled').length).toBeGreaterThan(
			0,
		)
		expect(
			scanMatrixCases(
				replaceMatrixOutcome(matrix, 'msg-1', 'errorCode', 'MALFORMED'),
				cases,
				'ruled',
			).length,
		).toBeGreaterThan(0)
		expect(scanMatrix(appendMatrixConflict(matrix, 'msg-1', 'errorCode', 'MALFORMED')).length).toBe(
			2,
		)
		expect(
			scanMatrixUnlisted(matrix, 'condition', [...MSG_CONDITIONS, 'unknownCondition']),
		).toHaveLength(1)
		expect(
			scanMatrixIdle(
				matrix,
				subjects.filter((subject) => subject.condition !== 'hugeBatCount'),
				'ruled',
			).map((finding) => finding.id),
		).toEqual(['msg-10'])
		expect(
			scanMatrixSpoken(
				replaceMatrixWhy(matrix, 'msg-1', 'Unsupported bytes return Failure through createMSG.'),
				MSG_SPOKEN_RULES,
			).map((finding) => finding.id),
		).toEqual(['msg-1'])
		expect(
			scanMatrixCases(
				matrix,
				[{ label: 'planted', subject: buildMsgSubject({ condition: 'unknown' }), observed: {} }],
				'ruled',
			).length,
		).toBeGreaterThan(0)
	})
})
