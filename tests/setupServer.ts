import type { Matrix, MatrixCase, MatrixRow, MatrixSubject, MatrixValue } from '@orkestrel/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isSuccess } from '@orkestrel/contract'
import { captureError, resolveRoot } from '@orkestrel/test'
import {
	MIME_MAX_DEPTH,
	MSG,
	MSG_BURNER_NAME_MAX,
	MSG_CATEGORY_DIRECTORY,
	MSG_CATEGORY_DOCUMENT,
	MSG_CATEGORY_ROOT,
	MSG_HEADER_BAT_COUNT_OFFSET,
	MSG_HEADER_BAT_START_OFFSET,
	MSG_HEADER_PROPERTY_START_OFFSET,
	MSG_HEADER_SBAT_COUNT_OFFSET,
	MSG_HEADER_SBAT_START_OFFSET,
	MSG_HEADER_XBAT_COUNT_OFFSET,
	MSG_HEADER_XBAT_START_OFFSET,
	MSG_MINI_STREAM_CUTOFF,
	MSG_PROP_NAME_SIZE_OFFSET,
	MSG_PROP_NEXT_PROPERTY_OFFSET,
	MSG_PROP_SIZE_OFFSET,
	burnCFB,
	createMSG,
	isMSGError,
	isMSGFile,
	parseMIMEPart,
} from '@src/core'
import {
	bigBlockSizeOf,
	buildEml,
	buildNestedMultipart,
	patchBytes,
	readByte,
	readPayload,
	toArrayBuffer,
} from './setup.js'

/**
 * Holds the absolute workspace root every path in this module resolves against.
 *
 * @remarks
 * `resolveRoot` resolves this file's own URL to the directory one above `tests/`.
 * The readers take a path string, so the URL is converted once here.
 */
export const WORKSPACE_ROOT = fileURLToPath(resolveRoot(import.meta))

/** Holds the directory carrying the binary `.msg` fixtures the core suites read. */
export const FIXTURES_ROOT = join(WORKSPACE_ROOT, 'tests', 'src', 'core', 'fixtures')

/** Holds the directory storing test-only Markdown decision matrices. */
export const MATRIX_DIRECTORY = join(WORKSPACE_ROOT, 'tests', 'fixtures', 'matrices')

/** Lists every rule area modeled by `tests/fixtures/matrices/msg.md`. */
export const MSG_AREAS: readonly string[] = Object.freeze([
	'format',
	'header',
	'fat',
	'directory',
	'stream',
	'property',
	'burn',
])

/** Lists every input form modeled by `tests/fixtures/matrices/msg.md`. */
export const MSG_INPUT_FORMS: readonly string[] = Object.freeze(['raw', 'descriptor'])

/** Lists every API boundary modeled by `tests/fixtures/matrices/msg.md`. */
export const MSG_BOUNDARIES: readonly string[] = Object.freeze(['constructor', 'result', 'helper'])

/** Lists every condition identifier covered by `tests/fixtures/matrices/msg.md`. */
export const MSG_CONDITIONS: readonly string[] = Object.freeze([
	'rawBytesNonCfb',
	'rawBytesEmpty',
	'namedNonEmail',
	'descriptorEml',
	'descriptorCfbMagic',
	'rawCfbFixture',
	'createMsgTotalFail',
	'truncatedUnder512',
	'truncatedAfterHeader',
	'hugeBatCount',
	'negativePropertyStart',
	'sector512Mark9',
	'fatSelfCycle',
	'sbatBadStart',
	'xbatBadStart',
	'difatLargeStream',
	'clampedEntryName',
	'directoryChildSelfCycle',
	'mimeNestingOverCap',
	'miniStreamUnderCutoff',
	'regularFatAtCutoff',
	'oversizedEntrySize',
	'unicodeNamedAndPid',
	'latin1Option',
	'attachmentInRange',
	'attachmentNegativeIndex',
	'attachmentPastEnd',
	'embeddedInnerMsg',
	'roundTripBurn',
	'burnEmlRefused',
	'burnOversizedName',
	'burnCyclicGraph',
])

/** Pairs prose concepts in `why` cells with the condition columns that ground them. */
export const MSG_SPOKEN_RULES: ReadonlyArray<readonly [RegExp, readonly string[]]> = Object.freeze([
	[/\bwith (?:raw|descriptor) input\b/iu, ['inputForm']],
	[/\bthrough (?:createMSG|parseMIMEPart|burnCFB)\b/iu, ['boundary']],
])

/**
 * Reads one binary fixture from {@link FIXTURES_ROOT} into bytes it owns.
 *
 * @param name - File name of the fixture, without any directory part.
 * @returns The fixture's bytes, copied out of the `node:fs` read so the caller
 * holds a plain `Uint8Array` whose `slice` copies rather than aliasing.
 * @throws The `node:fs` error when the directory holds no fixture of that name.
 * @remarks `readFileSync` returns a Node `Buffer`, whose overridden `slice` shares
 * memory with the read. Copying here is what keeps one caller's edit off another's
 * bytes, and it is why every suite reads through this one loader.
 *
 * @example
 * ```ts
 * const bytes = readFixture('test.msg')
 * bytes.slice(0, 8) // a copy — editing it leaves the fixture's own bytes alone
 * ```
 */
export function readFixture(name: string): Uint8Array {
	return new Uint8Array(readFileSync(join(FIXTURES_ROOT, name)))
}

/**
 * Clones a matrix with the named row removed.
 *
 * @param matrix - The source matrix.
 * @param id - The row identifier to remove.
 * @returns A shallow clone of `matrix` omitting row `id`.
 */
export function dropMatrixRow(matrix: Matrix, id: string): Matrix {
	const rows = matrix.rows.filter((row) => row.id !== id)
	if (rows.length === matrix.rows.length) {
		throw new Error(`Missing matrix row: ${id}`)
	}
	return { ...matrix, rows }
}

/**
 * Clones a matrix with the named row replaced by `transform`.
 *
 * @param matrix - The source matrix.
 * @param id - The row identifier to replace.
 * @param transform - The pure transform applied to the matching row.
 * @returns A shallow clone of `matrix` carrying the transformed row.
 */
export function replaceMatrixRow(
	matrix: Matrix,
	id: string,
	transform: (row: MatrixRow) => MatrixRow,
): Matrix {
	if (!matrix.rows.some((row) => row.id === id)) {
		throw new Error(`Missing matrix row: ${id}`)
	}
	return {
		...matrix,
		rows: matrix.rows.map((row) => (row.id === id ? transform(row) : row)),
	}
}

/**
 * Clones a matrix with one row's concluded value for `key` set to `value`.
 *
 * @param matrix - The source matrix.
 * @param id - The row identifier to update.
 * @param key - The outcome column name to update or append.
 * @param value - The replacement scalar outcome value.
 * @returns A shallow clone of `matrix` with row `id` concluding `value` for `key`.
 */
export function replaceMatrixOutcome(
	matrix: Matrix,
	id: string,
	key: string,
	value: MatrixValue,
): Matrix {
	return replaceMatrixRow(matrix, id, (row) => ({
		...row,
		outcomes: row.outcomes.some((outcome) => outcome.key === key)
			? row.outcomes.map((outcome) => (outcome.key === key ? { key, value } : outcome))
			: [...row.outcomes, { key, value }],
	}))
}

/**
 * Clones a matrix with one row's `why` rationale replaced.
 *
 * @param matrix - The source matrix.
 * @param id - The row identifier to update.
 * @param why - The replacement rationale text.
 * @returns A shallow clone of `matrix` carrying the updated rationale on row `id`.
 */
export function replaceMatrixWhy(matrix: Matrix, id: string, why: string): Matrix {
	return replaceMatrixRow(matrix, id, (row) => ({ ...row, why }))
}

/**
 * Clones a matrix with an appended conflicting duplicate of row `id`.
 *
 * @param matrix - The source matrix.
 * @param id - The source row identifier to duplicate.
 * @param key - The outcome column name altered on the duplicate row.
 * @param value - The conflicting scalar outcome value.
 * @param duplicate - The duplicate row identifier. Default: `'<scope>-999'`.
 * @returns A shallow clone of `matrix` with the conflicting duplicate row appended.
 */
export function appendMatrixConflict(
	matrix: Matrix,
	id: string,
	key: string,
	value: MatrixValue,
	duplicate = `${matrix.scope}-999`,
): Matrix {
	const source = matrix.rows.find((row) => row.id === id)
	if (source === undefined) {
		throw new Error(`Missing matrix row: ${id}`)
	}
	const updated = replaceMatrixOutcome(
		{ ...matrix, rows: [{ ...source, id: duplicate }] },
		duplicate,
		key,
		value,
	)
	return {
		...matrix,
		rows: [...matrix.rows, ...updated.rows],
	}
}

/**
 * Builds the Cartesian product of named matrix condition axes as flat subjects.
 *
 * @param axes - Ordered map from condition column name to candidate scalar values.
 * @returns Every combination of condition values in axis declaration order.
 */
export function buildMatrixSubjects(
	axes: Readonly<Record<string, readonly MatrixValue[]>>,
): readonly MatrixSubject[] {
	return Object.entries(axes).reduce<readonly MatrixSubject[]>(
		(subjects, [field, values]) =>
			subjects.flatMap((subject) => values.map((value) => ({ ...subject, [field]: value }))),
		[{}],
	)
}

/** Builds a complete {@link MatrixSubject} for `tests/fixtures/matrices/msg.md`. */
export function buildMsgSubject(fields: Partial<MatrixSubject>): MatrixSubject {
	return {
		area: 'format',
		inputForm: 'na',
		boundary: 'na',
		condition: 'rawCfbFixture',
		...fields,
	}
}

function writeInt32Edits(offset: number, value: number): ReadonlyArray<readonly [number, number]> {
	return [
		[offset, value & 0xff],
		[offset + 1, (value >>> 8) & 0xff],
		[offset + 2, (value >>> 16) & 0xff],
		[offset + 3, (value >>> 24) & 0xff],
	]
}

/** Observes real `MSG`, `createMSG`, `burnCFB`, and `parseMIMEPart` behavior across `tests/fixtures/matrices/msg.md`. */
export function collectMsgCases(): readonly MatrixCase[] {
	const testBytes = readFixture('test.msg')
	const header = new DataView(testBytes.buffer, testBytes.byteOffset, testBytes.byteLength)
	const sectorSize = bigBlockSizeOf(testBytes)
	const propertyStart = header.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true)
	const firstFatSector = header.getInt32(MSG_HEADER_BAT_START_OFFSET, true)
	const entryBase = (propertyStart + 1) * sectorSize
	const cases: MatrixCase[] = []

	// Format detection & entry boundaries
	const nonCfbErr = captureError(() => new MSG(toArrayBuffer(new TextEncoder().encode('plain'))))
	cases.push({
		label: 'format/rawBytesNonCfb',
		subject: buildMsgSubject({ area: 'format', inputForm: 'raw', condition: 'rawBytesNonCfb' }),
		observed: {
			behavior: isMSGError(nonCfbErr) ? 'refused' : 'parsed',
			format: 'na',
			errorCode: isMSGError(nonCfbErr) ? nonCfbErr.code : 'clear',
		},
	})

	const emptyErr = captureError(() => new MSG(new ArrayBuffer(0)))
	cases.push({
		label: 'format/rawBytesEmpty',
		subject: buildMsgSubject({ area: 'format', inputForm: 'raw', condition: 'rawBytesEmpty' }),
		observed: {
			behavior: isMSGError(emptyErr) ? 'refused' : 'parsed',
			format: 'na',
			errorCode: isMSGError(emptyErr) ? emptyErr.code : 'clear',
		},
	})

	const namedTxtErr = captureError(
		() => new MSG({ bytes: new TextEncoder().encode('hi'), name: 'note.txt' }),
	)
	cases.push({
		label: 'format/namedNonEmail',
		subject: buildMsgSubject({
			area: 'format',
			inputForm: 'descriptor',
			boundary: 'constructor',
			condition: 'namedNonEmail',
		}),
		observed: {
			behavior: isMSGError(namedTxtErr) ? 'refused' : 'parsed',
			format: 'na',
			errorCode: isMSGError(namedTxtErr) ? namedTxtErr.code : 'clear',
		},
	})

	const emlParsed = new MSG({
		bytes: buildEml([['Subject', 'Hi']], 'Body'),
		name: 'message.eml',
	})
	cases.push({
		label: 'format/descriptorEml',
		subject: buildMsgSubject({
			area: 'format',
			inputForm: 'descriptor',
			condition: 'descriptorEml',
		}),
		observed: {
			behavior: emlParsed.chain.format === 'eml' ? 'parsed' : 'other',
			format: emlParsed.chain.format,
			errorCode: 'clear',
		},
	})

	const sniffedMsg = new MSG({ bytes: testBytes, name: 'unnamed.bin' })
	cases.push({
		label: 'format/descriptorCfbMagic',
		subject: buildMsgSubject({
			area: 'format',
			inputForm: 'descriptor',
			condition: 'descriptorCfbMagic',
		}),
		observed: {
			behavior: sniffedMsg.chain.format === 'msg' ? 'parsed' : 'other',
			format: sniffedMsg.chain.format,
			errorCode: 'clear',
		},
	})

	const rawMsg = new MSG(toArrayBuffer(testBytes))
	cases.push({
		label: 'format/rawCfbFixture',
		subject: buildMsgSubject({ area: 'format', inputForm: 'raw', condition: 'rawCfbFixture' }),
		observed: {
			behavior: rawMsg.chain.format === 'msg' ? 'parsed' : 'other',
			format: rawMsg.chain.format,
			errorCode: 'clear',
		},
	})

	const failResult = createMSG(toArrayBuffer(new TextEncoder().encode('hello')))
	cases.push({
		label: 'format/createMsgTotalFail',
		subject: buildMsgSubject({
			area: 'format',
			boundary: 'result',
			condition: 'createMsgTotalFail',
		}),
		observed: {
			behavior: !isSuccess(failResult) ? 'failureResult' : 'success',
			format: 'na',
			errorCode:
				!isSuccess(failResult) && isMSGError(failResult.error) ? failResult.error.code : 'clear',
		},
	})

	// CFB header bounds
	const under512 = new Uint8Array(511)
	under512.set(testBytes.subarray(0, 8), 0)
	const under512Err = captureError(() => new MSG(toArrayBuffer(under512)))
	cases.push({
		label: 'header/truncatedUnder512',
		subject: buildMsgSubject({ area: 'header', condition: 'truncatedUnder512' }),
		observed: {
			behavior: isMSGError(under512Err) ? 'refused' : 'parsed',
			format: 'na',
			errorCode: isMSGError(under512Err) ? under512Err.code : 'clear',
		},
	})

	const truncated700Err = captureError(() => new MSG(toArrayBuffer(testBytes.slice(0, 700))))
	cases.push({
		label: 'header/truncatedAfterHeader',
		subject: buildMsgSubject({ area: 'header', condition: 'truncatedAfterHeader' }),
		observed: {
			behavior: isMSGError(truncated700Err) ? 'refused' : 'parsed',
			format: 'na',
			errorCode: isMSGError(truncated700Err) ? truncated700Err.code : 'clear',
		},
	})

	const hugeBat = patchBytes(testBytes, writeInt32Edits(MSG_HEADER_BAT_COUNT_OFFSET, 0x7fffffff))
	const hugeBatErr = captureError(() => new MSG(toArrayBuffer(hugeBat)))
	cases.push({
		label: 'header/hugeBatCount',
		subject: buildMsgSubject({ area: 'header', condition: 'hugeBatCount' }),
		observed: {
			behavior: isMSGError(hugeBatErr) ? 'refused' : 'parsed',
			format: 'na',
			errorCode: isMSGError(hugeBatErr) ? hugeBatErr.code : 'clear',
		},
	})

	const negPropStart = patchBytes(testBytes, writeInt32Edits(MSG_HEADER_PROPERTY_START_OFFSET, -2))
	const negPropErr = captureError(() => new MSG(toArrayBuffer(negPropStart)))
	cases.push({
		label: 'header/negativePropertyStart',
		subject: buildMsgSubject({ area: 'header', condition: 'negativePropertyStart' }),
		observed: {
			behavior: isMSGError(negPropErr) ? 'refused' : 'parsed',
			format: 'na',
			errorCode: isMSGError(negPropErr) ? negPropErr.code : 'clear',
		},
	})

	cases.push({
		label: 'header/sector512Mark9',
		subject: buildMsgSubject({ area: 'header', condition: 'sector512Mark9' }),
		observed: {
			behavior: sectorSize === 512 && rawMsg.chain.format === 'msg' ? 'parsed512' : 'other',
			format: rawMsg.chain.format,
			errorCode: 'clear',
		},
	})

	// FAT, SBAT, XBAT chains
	const fatEntryOffset = (firstFatSector + 1) * sectorSize + propertyStart * 4
	const fatCycleBytes = patchBytes(testBytes, writeInt32Edits(fatEntryOffset, propertyStart))
	const fatCycleErr = captureError(() => new MSG(toArrayBuffer(fatCycleBytes)))
	cases.push({
		label: 'fat/fatSelfCycle',
		subject: buildMsgSubject({ area: 'fat', condition: 'fatSelfCycle' }),
		observed: {
			behavior: isMSGError(fatCycleErr) && fatCycleErr.code === 'CYCLE' ? 'cycleRefused' : 'other',
			format: 'msg',
			errorCode: isMSGError(fatCycleErr) ? fatCycleErr.code : 'clear',
		},
	})

	const badSbat = patchBytes(testBytes, [
		...writeInt32Edits(MSG_HEADER_SBAT_COUNT_OFFSET, 1),
		...writeInt32Edits(MSG_HEADER_SBAT_START_OFFSET, 999_999),
	])
	const badSbatErr = captureError(() => new MSG(toArrayBuffer(badSbat)))
	cases.push({
		label: 'fat/sbatBadStart',
		subject: buildMsgSubject({ area: 'fat', condition: 'sbatBadStart' }),
		observed: {
			behavior: isMSGError(badSbatErr) ? 'refused' : 'parsed',
			format: 'msg',
			errorCode: isMSGError(badSbatErr) ? badSbatErr.code : 'clear',
		},
	})

	const badXbat = patchBytes(testBytes, [
		...writeInt32Edits(MSG_HEADER_XBAT_COUNT_OFFSET, 1),
		...writeInt32Edits(MSG_HEADER_XBAT_START_OFFSET, 999_999),
	])
	const badXbatErr = captureError(() => new MSG(toArrayBuffer(badXbat)))
	cases.push({
		label: 'fat/xbatBadStart',
		subject: buildMsgSubject({ area: 'fat', condition: 'xbatBadStart' }),
		observed: {
			behavior: isMSGError(badXbatErr) ? 'refused' : 'parsed',
			format: 'msg',
			errorCode: isMSGError(badXbatErr) ? badXbatErr.code : 'clear',
		},
	})

	const difatBinary = burnCFB([
		{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [1], length: 0 },
		{ name: 'Large', category: MSG_CATEGORY_DOCUMENT, length: 8_322_560 },
	])
	const difatMsg = new MSG(difatBinary)
	cases.push({
		label: 'fat/difatLargeStream',
		subject: buildMsgSubject({ area: 'fat', condition: 'difatLargeStream' }),
		observed: {
			behavior: difatMsg.chain.format === 'msg' ? 'difatParsed' : 'other',
			format: difatMsg.chain.format,
			errorCode: 'clear',
		},
	})

	// Directory entries and hierarchy cycles
	const clampedBytes = patchBytes(testBytes, [
		[entryBase + MSG_PROP_NAME_SIZE_OFFSET, 0xfe],
		[entryBase + MSG_PROP_NAME_SIZE_OFFSET + 1, 0xff],
	])
	const clampedMsg = new MSG(toArrayBuffer(clampedBytes))
	cases.push({
		label: 'directory/clampedEntryName',
		subject: buildMsgSubject({ area: 'directory', condition: 'clampedEntryName' }),
		observed: {
			behavior: clampedMsg.fields?.category === 'msg' ? 'clampedInBounds' : 'other',
			format: clampedMsg.chain.format,
			errorCode: 'clear',
		},
	})

	const dirCycleBytes = patchBytes(
		testBytes,
		writeInt32Edits(entryBase + 128 + MSG_PROP_NEXT_PROPERTY_OFFSET, 1),
	)
	const dirCycleErr = captureError(() => new MSG(toArrayBuffer(dirCycleBytes)))
	cases.push({
		label: 'directory/directoryChildSelfCycle',
		subject: buildMsgSubject({ area: 'directory', condition: 'directoryChildSelfCycle' }),
		observed: {
			behavior: isMSGError(dirCycleErr) && dirCycleErr.code === 'CYCLE' ? 'cycleRefused' : 'other',
			format: 'msg',
			errorCode: isMSGError(dirCycleErr) ? dirCycleErr.code : 'clear',
		},
	})

	const mimeRaw = new TextDecoder().decode(buildNestedMultipart(MIME_MAX_DEPTH + 2))
	const mimeCycleErr = captureError(() => parseMIMEPart(mimeRaw))
	cases.push({
		label: 'directory/mimeNestingOverCap',
		subject: buildMsgSubject({
			area: 'directory',
			boundary: 'helper',
			condition: 'mimeNestingOverCap',
		}),
		observed: {
			behavior:
				isMSGError(mimeCycleErr) && mimeCycleErr.code === 'CYCLE' ? 'cycleRefused' : 'other',
			format: 'eml',
			errorCode: isMSGError(mimeCycleErr) ? mimeCycleErr.code : 'clear',
		},
	})

	// Stream storage and bounds
	const miniPayload = Uint8Array.from(
		{ length: MSG_MINI_STREAM_CUTOFF - 1 },
		(_, index) => (index * 3 + 1) % 251,
	)
	const miniBurn = burnCFB([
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
			binaryProvider: readPayload.bind(undefined, miniPayload),
			length: miniPayload.length,
		},
	])
	const miniMsg = new MSG(miniBurn)
	cases.push({
		label: 'stream/miniStreamUnderCutoff',
		subject: buildMsgSubject({ area: 'stream', condition: 'miniStreamUnderCutoff' }),
		observed: {
			behavior:
				miniMsg.attachment(0).bytes.length === miniPayload.length ? 'miniFatStream' : 'other',
			format: miniMsg.chain.format,
			errorCode: 'clear',
		},
	})

	const regularPayload = Uint8Array.from(
		{ length: MSG_MINI_STREAM_CUTOFF },
		(_, index) => (index * 7 + 2) % 251,
	)
	const regularBurn = burnCFB([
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
			binaryProvider: readPayload.bind(undefined, regularPayload),
			length: regularPayload.length,
		},
	])
	const regularMsg = new MSG(regularBurn)
	cases.push({
		label: 'stream/regularFatAtCutoff',
		subject: buildMsgSubject({ area: 'stream', condition: 'regularFatAtCutoff' }),
		observed: {
			behavior:
				regularMsg.attachment(0).bytes.length === regularPayload.length
					? 'regularFatStream'
					: 'other',
			format: regularMsg.chain.format,
			errorCode: 'clear',
		},
	})

	const tinySubjectBytes = burnCFB([
		{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [1], length: 0 },
		{
			name: '__substg1.0_0037001F',
			category: MSG_CATEGORY_DOCUMENT,
			binaryProvider: readPayload.bind(undefined, new Uint8Array([0x41, 0x00])),
			length: 2,
		},
	])
	const tinyHeader = new DataView(
		tinySubjectBytes.buffer,
		tinySubjectBytes.byteOffset,
		tinySubjectBytes.byteLength,
	)
	const tinyPropStart = tinyHeader.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true)
	const tinyEntryBase = (tinyPropStart + 1) * bigBlockSizeOf(tinySubjectBytes)
	const oversizedSizeBytes = patchBytes(
		tinySubjectBytes,
		writeInt32Edits(tinyEntryBase + 128 + MSG_PROP_SIZE_OFFSET, 0x7fffffff),
	)
	const oversizedSizeErr = captureError(() => new MSG(toArrayBuffer(oversizedSizeBytes)))
	cases.push({
		label: 'stream/oversizedEntrySize',
		subject: buildMsgSubject({ area: 'stream', condition: 'oversizedEntrySize' }),
		observed: {
			behavior: isMSGError(oversizedSizeErr) ? 'refused' : 'parsed',
			format: 'msg',
			errorCode: isMSGError(oversizedSizeErr) ? oversizedSizeErr.code : 'clear',
		},
	})

	// Property extraction, attachments, and range checks
	const unicodeMsg = new MSG(toArrayBuffer(readFixture('unicode1.msg')))
	cases.push({
		label: 'property/unicodeNamedAndPid',
		subject: buildMsgSubject({ area: 'property', condition: 'unicodeNamedAndPid' }),
		observed: {
			behavior: unicodeMsg.fields?.category === 'msg' ? 'decodedUnicode' : 'other',
			format: unicodeMsg.chain.format,
			errorCode: 'clear',
		},
	})

	const latin1Msg = new MSG(toArrayBuffer(testBytes), { encoding: 'latin1' })
	cases.push({
		label: 'property/latin1Option',
		subject: buildMsgSubject({ area: 'property', condition: 'latin1Option' }),
		observed: {
			behavior: latin1Msg.fields?.category === 'msg' ? 'parsedLatin1' : 'other',
			format: latin1Msg.chain.format,
			errorCode: 'clear',
		},
	})

	const attachmentMsg = new MSG(toArrayBuffer(readFixture('attachmentFiles.msg')))
	const firstAttachment = attachmentMsg.attachment(0)
	cases.push({
		label: 'property/attachmentInRange',
		subject: buildMsgSubject({ area: 'property', condition: 'attachmentInRange' }),
		observed: {
			behavior: firstAttachment.name.length > 0 ? 'readAttachment' : 'other',
			format: attachmentMsg.chain.format,
			errorCode: 'clear',
		},
	})

	const negIdxErr = captureError(() => rawMsg.attachment(-1))
	cases.push({
		label: 'property/attachmentNegativeIndex',
		subject: buildMsgSubject({ area: 'property', condition: 'attachmentNegativeIndex' }),
		observed: {
			behavior: isMSGError(negIdxErr) ? 'refused' : 'other',
			format: 'msg',
			errorCode: isMSGError(negIdxErr) ? negIdxErr.code : 'clear',
		},
	})

	const pastEndErr = captureError(() => rawMsg.attachment(9999))
	cases.push({
		label: 'property/attachmentPastEnd',
		subject: buildMsgSubject({ area: 'property', condition: 'attachmentPastEnd' }),
		observed: {
			behavior: isMSGError(pastEndErr) ? 'refused' : 'other',
			format: 'msg',
			errorCode: isMSGError(pastEndErr) ? pastEndErr.code : 'clear',
		},
	})

	const outerMsg = new MSG(toArrayBuffer(readFixture('msgInMsg.msg')))
	const innerIdx = (outerMsg.fields?.attachments ?? []).findIndex(
		(attachment) => attachment.innerMSGContent === true,
	)
	const innerBytes = outerMsg.attachment(innerIdx).bytes
	const innerView = new DataView(innerBytes.buffer, innerBytes.byteOffset, innerBytes.byteLength)
	cases.push({
		label: 'property/embeddedInnerMsg',
		subject: buildMsgSubject({ area: 'property', condition: 'embeddedInnerMsg' }),
		observed: {
			behavior: isMSGFile(innerView) ? 'nestedMsg' : 'other',
			format: outerMsg.chain.format,
			errorCode: 'clear',
		},
	})

	// Burn round-trip & refusals
	const burned = rawMsg.burn()
	const reparsedBurn = new MSG(toArrayBuffer(burned))
	cases.push({
		label: 'burn/roundTripBurn',
		subject: buildMsgSubject({ area: 'burn', condition: 'roundTripBurn' }),
		observed: {
			behavior: reparsedBurn.fields?.subject === rawMsg.fields?.subject ? 'rebuiltCfb' : 'other',
			format: reparsedBurn.chain.format,
			errorCode: 'clear',
		},
	})

	const burnEmlErr = captureError(() => emlParsed.burn())
	cases.push({
		label: 'burn/burnEmlRefused',
		subject: buildMsgSubject({ area: 'burn', condition: 'burnEmlRefused' }),
		observed: {
			behavior: isMSGError(burnEmlErr) ? 'refused' : 'other',
			format: 'eml',
			errorCode: isMSGError(burnEmlErr) ? burnEmlErr.code : 'clear',
		},
	})

	const oversizedNameErr = captureError(() =>
		burnCFB([
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [1], length: 0 },
			{
				name: 'a'.repeat(MSG_BURNER_NAME_MAX + 1),
				category: MSG_CATEGORY_DOCUMENT,
				binaryProvider: readByte,
				length: 1,
			},
		]),
	)
	cases.push({
		label: 'burn/burnOversizedName',
		subject: buildMsgSubject({ area: 'burn', boundary: 'helper', condition: 'burnOversizedName' }),
		observed: {
			behavior: isMSGError(oversizedNameErr) ? 'refused' : 'other',
			format: 'msg',
			errorCode: isMSGError(oversizedNameErr) ? oversizedNameErr.code : 'clear',
		},
	})

	const cyclicBurnErr = captureError(() =>
		burnCFB([
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [1], length: 0 },
			{ name: 'First', category: MSG_CATEGORY_DIRECTORY, children: [2], length: 0 },
			{ name: 'Second', category: MSG_CATEGORY_DIRECTORY, children: [1], length: 0 },
		]),
	)
	cases.push({
		label: 'burn/burnCyclicGraph',
		subject: buildMsgSubject({ area: 'burn', boundary: 'helper', condition: 'burnCyclicGraph' }),
		observed: {
			behavior: isMSGError(cyclicBurnErr) ? 'refused' : 'other',
			format: 'msg',
			errorCode: isMSGError(cyclicBurnErr) ? cyclicBurnErr.code : 'clear',
		},
	})

	return cases
}
