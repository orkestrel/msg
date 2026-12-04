import type { Result } from '@orkestrel/contract'
import type { MatrixCase, MatrixSubject } from '@orkestrel/test'
import type { MSGBurnerEntry, MSGInput, MSGInterface } from '@src/core'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { attempt, isSuccess, seededRandom } from '@orkestrel/contract'
import { captureError, requireValue, resolveRoot } from '@orkestrel/test'
import {
	FALLBACK_ATTACHMENT_NAME,
	MIME_MAX_DEPTH,
	MSG,
	MSG_BURNER_NAME_MAX,
	MSG_CATEGORY_DIRECTORY,
	MSG_CATEGORY_DOCUMENT,
	MSG_CATEGORY_ROOT,
	MSG_DIRECTORY_ENTRY_SIZE,
	MSG_FILE_HEADER,
	MSG_HEADER_BAT_COUNT_OFFSET,
	MSG_HEADER_BAT_START_OFFSET,
	MSG_HEADER_PROPERTY_START_OFFSET,
	MSG_HEADER_SBAT_COUNT_OFFSET,
	MSG_HEADER_SBAT_START_OFFSET,
	MSG_HEADER_XBAT_COUNT_OFFSET,
	MSG_HEADER_XBAT_START_OFFSET,
	MSG_MINI_SECTOR_SIZE,
	MSG_MINI_STREAM_CUTOFF,
	MSG_PROP_CATEGORY_OFFSET,
	MSG_PROP_CHILD_PROPERTY_OFFSET,
	MSG_PROP_NAME_SIZE_OFFSET,
	MSG_PROP_NEXT_PROPERTY_OFFSET,
	MSG_PROP_PREVIOUS_PROPERTY_OFFSET,
	MSG_PROP_SIZE_OFFSET,
	MSG_PROP_START_BLOCK_OFFSET,
	MSG_S_BIG_BLOCK_MARK,
	MSG_SECTOR_SIZE,
	RTF_COMPRESSED_MAGIC,
	RTF_DICTIONARY,
	RTF_MAX_DEPTH,
	RTF_UNCOMPRESSED_MAGIC,
	burnCFB,
	collectMessages,
	compareCFBName,
	createMSG,
	extractMessage,
	extractRTFHTML,
	isMSGError,
	isMSGFile,
	parseMIMEPart,
	renderMessageHTML,
	renderMessageText,
} from '@src/core'
import {
	asciiBytes,
	bigBlockSizeOf,
	buildEml,
	buildNestedMultipart,
	patchBytes,
	readByte,
	readPayload,
	toArrayBuffer,
	withByteOffset,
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
	'directoryEntryShared',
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
	'burnVolumeOverBound',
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

	// `Mirror` takes the child pointer of `Archive`, so the walk reaches one stream from both storages
	const sharedBytes = buildCompoundFile([
		{ name: 'Archive', children: [{ name: 'Ledger', bytes: new Uint8Array(0) }] },
		{ name: 'Mirror', children: [] },
	])
	const sharedHeader = new DataView(
		sharedBytes.buffer,
		sharedBytes.byteOffset,
		sharedBytes.byteLength,
	)
	const archiveEntry = Buffer.from(sharedBytes).indexOf(Buffer.from('Archive\0', 'utf16le'))
	const mirrorEntry = Buffer.from(sharedBytes).indexOf(Buffer.from('Mirror\0', 'utf16le'))
	const sharedTreeBytes = patchBytes(
		sharedBytes,
		writeInt32Edits(
			mirrorEntry + MSG_PROP_CHILD_PROPERTY_OFFSET,
			sharedHeader.getInt32(archiveEntry + MSG_PROP_CHILD_PROPERTY_OFFSET, true),
		),
	)
	const sharedTreeErr = captureError(() => new MSG(toArrayBuffer(sharedTreeBytes)))
	cases.push({
		label: 'directory/directoryEntryShared',
		subject: buildMsgSubject({ area: 'directory', condition: 'directoryEntryShared' }),
		observed: {
			behavior:
				isMSGError(sharedTreeErr) && sharedTreeErr.code === 'CYCLE' ? 'cycleRefused' : 'other',
			format: 'msg',
			errorCode: isMSGError(sharedTreeErr) ? sharedTreeErr.code : 'clear',
		},
	})

	const mimeRaw = buildNestedMultipart(MIME_MAX_DEPTH + 2)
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
			provider: readPayload.bind(undefined, miniPayload),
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
			provider: readPayload.bind(undefined, regularPayload),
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
			provider: readPayload.bind(undefined, new Uint8Array([0x41, 0x00])),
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
		(attachment) => attachment.embedded === true,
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
				provider: readByte,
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

	const overBoundErr = captureError(
		() => new MSG(buildBurnFile({ embeddings: 256, named: 0, empty: 2048 })),
	)
	cases.push({
		label: 'burn/burnVolumeOverBound',
		subject: buildMsgSubject({
			area: 'burn',
			boundary: 'constructor',
			condition: 'burnVolumeOverBound',
		}),
		observed: {
			behavior: isMSGError(overBoundErr) ? 'refused' : 'parsed',
			format: 'msg',
			errorCode: isMSGError(overBoundErr) ? overBoundErr.code : 'clear',
		},
	})

	return cases
}

// === RTF

/** Lists every lexer state `tests/fixtures/matrices/rtf.md` models, `refused` naming a document `extractRTFHTML` answers `undefined` for. */
export const RTF_LEXER_STATES: readonly string[] = Object.freeze([
	'text',
	'escape',
	'word',
	'parameter',
	'hex',
	'nibble',
	'end',
	'refused',
])

/** Maps every byte event `tests/fixtures/matrices/rtf.md` models to the byte `collectRTFCases` feeds for it. */
export const RTF_LEXER_EVENTS: Readonly<Record<string, string>> = Object.freeze({
	letter: 'q',
	hexLetter: 'b',
	digit: '6',
	minus: '-',
	space: ' ',
	newline: '\n',
	backslash: '\\',
	open: '{',
	close: '}',
	quote: "'",
	star: '*',
	other: '!',
})

/** Maps every depth guard `tests/fixtures/matrices/rtf.md` models to the open groups `collectRTFCases` feeds an event at. */
export const RTF_LEXER_DEPTHS: Readonly<Record<string, number>> = Object.freeze({
	zero: 0,
	outer: 1,
	inner: 2,
	full: RTF_MAX_DEPTH,
})

/** Lists every output `tests/fixtures/matrices/rtf.md` names for the text an event adds to the extracted HTML. */
export const RTF_LEXER_OUTPUTS: readonly string[] = Object.freeze([
	'nothing',
	'byte',
	'decoded',
	'break',
	'ignorable',
	'refused',
])

/** Holds the opening of an HTML-encapsulating document that leaves the lexer in `text` at depth 1. */
const RTF_HTML_HEADER = '{\\rtf1\\ansi\\ansicpg1252\\fromhtml1 '

/** Maps each lexer state to the bytes that reach it from `text` while adding no text. */
const RTF_STATE_PREFIXES: Readonly<Record<string, string>> = Object.freeze({
	text: '',
	escape: '\\',
	word: '\\zq',
	parameter: '\\zq5',
	hex: "\\'",
	nibble: "\\'4",
	end: '}',
	refused: "\\'q",
})

/**
 * Lists, per target state, the continuations that identify it: each continuation's extracted text
 * ends with the paired pattern, or the document refuses when the pattern is `undefined`, and the
 * text before every match is the same.
 */
const RTF_STATE_SIGNATURES: ReadonlyArray<{
	readonly to: string
	readonly output: string | undefined
	readonly checks: ReadonlyArray<readonly [string, RegExp | undefined]>
}> = Object.freeze([
	{
		to: 'text',
		output: undefined,
		checks: [
			['Q', /Q$/u],
			['7', /7$/u],
		],
	},
	{
		to: 'escape',
		output: undefined,
		checks: [
			['{', /\{$/u],
			['Q ', /$/u],
		],
	},
	{
		to: 'word',
		output: undefined,
		checks: [
			['Q ', /$/u],
			["'41", /'41$/u],
		],
	},
	{
		to: 'parameter',
		output: undefined,
		checks: [
			['Q', /Q$/u],
			['7', /$/u],
		],
	},
	{
		to: 'hex',
		output: undefined,
		checks: [
			['41', /A$/u],
			['Q', undefined],
		],
	},
	{
		to: 'nibble',
		output: undefined,
		checks: [
			['Q', undefined],
			['1Q', /.Q$/su],
		],
	},
	{
		to: 'end',
		output: undefined,
		checks: [
			['Q', /$/u],
			['\\{', /$/u],
			['\\htmltag Q', /$/u],
		],
	},
	{
		to: 'refused',
		output: 'refused',
		checks: [
			['Q', undefined],
			['41', undefined],
		],
	},
	{
		to: 'text',
		output: 'ignorable',
		checks: [
			['Q', /$/u],
			['\\b Q', /$/u],
			['\\htmltag Q', /Q$/u],
		],
	},
])

function readRTFEffect(
	rtf: string,
	tail: RegExp | undefined,
): { readonly held: boolean; readonly effect: string | undefined } {
	const html = extractRTFHTML(new TextEncoder().encode(rtf))
	const match = html === undefined || tail === undefined ? null : tail.exec(html)
	return {
		held: tail === undefined ? html === undefined : match !== null,
		effect: match === null ? undefined : match.input.slice(0, match.index),
	}
}

function classifyRTFEffect(effect: string | undefined, sample: string): string {
	if (effect === undefined) return 'refused'
	if (effect === '') return 'nothing'
	if (effect === sample) return 'byte'
	if (effect === '\r\n') return 'break'
	// The nibble prefix supplies high nibble 4, so the event's hex digit completes byte 0x4N.
	return /^[0-9a-f]$/u.test(sample) && effect === String.fromCharCode(0x40 | parseInt(sample, 16))
		? 'decoded'
		: effect
}

/**
 * Observes `extractRTFHTML` at every state, event, and depth cell of `tests/fixtures/matrices/rtf.md`.
 *
 * @remarks
 * Each cell feeds the state's prefix and the event's byte at the depth's open groups, then each
 * target state's continuations, and observes the one target whose continuations all read as that
 * state predicts; a cell no target or two targets fit observes the fitting targets joined by `+`.
 * The output classifies the text the event adds. A document at depth `zero` opens its
 * encapsulating group after the event, and `end` and `refused` ignore the depth.
 */
export function collectRTFCases(): readonly MatrixCase[] {
	const closers = '}'.repeat(RTF_MAX_DEPTH + 1)
	return RTF_LEXER_STATES.flatMap((from) =>
		Object.entries(RTF_LEXER_EVENTS).flatMap(([event, sample]) =>
			Object.entries(RTF_LEXER_DEPTHS).map(([depth, groups]): MatrixCase => {
				const open = from === 'end' || from === 'refused' ? 1 : groups
				const lead = `${RTF_STATE_PREFIXES[from] ?? ''}${sample}`
				const fits = RTF_STATE_SIGNATURES.flatMap((signature) => {
					const readings = signature.checks.map(([continuation, tail]) =>
						readRTFEffect(
							open === 0
								? `${lead}${continuation}${RTF_HTML_HEADER}${closers}`
								: `${RTF_HTML_HEADER}${'{'.repeat(open - 1)}${lead}${continuation}${closers}`,
							tail,
						),
					)
					const effects = [
						...new Set(readings.flatMap(({ effect }) => (effect === undefined ? [] : [effect]))),
					]
					return readings.every(({ held }) => held) && effects.length <= 1
						? [
								{
									to: signature.to,
									output: signature.output ?? classifyRTFEffect(effects[0], sample),
								},
							]
						: []
				})
				return {
					label: `${from}/${event}/${depth}`,
					subject: { from, event, depth },
					observed: {
						to: fits.map(({ to }) => to).join('+'),
						output: fits.map(({ output }) => output).join('+'),
					},
				}
			}),
		),
	)
}

/**
 * Computes the MS-OXRTFCP CRC of compressed RTF content bit by bit, a route independent of
 * `RTF_CRC_TABLE`.
 */
export function computeRTFCRC(content: Uint8Array): number {
	return (
		content.reduce(
			(crc, byte) =>
				Array.from({ length: 8 }).reduce<number>(
					(value) => (value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1),
					(crc ^ byte) >>> 0,
				),
			0,
		) >>> 0
	)
}

/**
 * Frames compressed RTF content in its 16-byte header: `COMPSIZE` from the content length, the
 * given `RAWSIZE` and `COMPTYPE`, and a CRC of 0 for `MELA` and the {@link computeRTFCRC} CRC
 * otherwise.
 */
export function frameCompressedRTF(
	content: Uint8Array,
	raw: number,
	magic: number = RTF_COMPRESSED_MAGIC,
): Uint8Array {
	const body = new Uint8Array(16 + content.length)
	const view = new DataView(body.buffer)
	view.setUint32(0, content.length + 12, true)
	view.setUint32(4, raw, true)
	view.setUint32(8, magic, true)
	view.setUint32(12, magic === RTF_UNCOMPRESSED_MAGIC ? 0 : computeRTFCRC(content), true)
	body.set(content, 16)
	return body
}

/**
 * Builds a compressed RTF body that decompresses to the given RTF bytes: `MELA` content of the
 * bytes themselves for {@link RTF_UNCOMPRESSED_MAGIC}, and for any other `COMPTYPE` content of
 * literal tokens closed by the end reference.
 */
export function buildCompressedRTF(
	rtf: Uint8Array,
	magic: number = RTF_COMPRESSED_MAGIC,
): Uint8Array {
	const end = (RTF_DICTIONARY.length + rtf.length) % 4096
	return frameCompressedRTF(
		magic === RTF_UNCOMPRESSED_MAGIC
			? rtf
			: Uint8Array.from(
					Array.from({ length: rtf.length + 1 }, (_, index) => [
						...(index % 8 === 0 ? [rtf.length - index < 8 ? 1 << (rtf.length - index) : 0] : []),
						...(index === rtf.length ? [end >>> 4, (end & 0x0f) << 4] : [rtf[index] ?? 0]),
					]).flat(),
				),
		rtf.length,
		magic,
	)
}

// === MSG builders

/** Describes one stream, which carries `bytes`, or one storage, which carries `children`, of a compound file. */
export interface CompoundNode {
	readonly name: string
	readonly bytes?: Uint8Array
	readonly children?: readonly CompoundNode[]
}

/**
 * Describes one MSG message, attachment, or recipient object for {@link buildMessageNodes}.
 *
 * @remarks
 * - `streams` — variable-size values, each the property tag its `__substg1.0_` stream names and
 *   the stream's bytes
 * - `properties` — fixed-size values, each the property tag and the 8 value bytes the property
 *   stream carries
 * - `object` — the storage an attachment carries as `__substg1.0_3701000D`: an embedded message,
 *   or a custom storage whose own `nodes` stand in for an OLE object
 * - `nodes` — further raw streams and storages, such as a `__nameid_version1.0` storage
 */
export interface MessageFixture {
	readonly streams?: ReadonlyArray<readonly [number, Uint8Array]>
	readonly properties?: ReadonlyArray<readonly [number, Uint8Array]>
	readonly recipients?: readonly MessageFixture[]
	readonly attachments?: readonly MessageFixture[]
	readonly object?: MessageFixture
	readonly nodes?: readonly CompoundNode[]
}

/** Describes one named property for {@link buildNameStorage}: a numeric `lid` or a string `name` in a property set. */
export interface NamedPropertyFixture {
	readonly set: string
	readonly lid?: number
	readonly name?: string
}

/** Maps a property this suite writes to its MAPI property tag, type included. */
export const PROPERTY_TAGS = Object.freeze({
	subject: 0x0037001f,
	subjectString8: 0x0037001e,
	senderName: 0x0c1a001f,
	senderSMTPAddress: 0x5d01001f,
	body: 0x1000001f,
	deliveryTime: 0x0e060040,
	messageCodepage: 0x3ffd0003,
	displayName: 0x3001001f,
	displayNameString8: 0x3001001e,
	recipientType: 0x0c150003,
	smtpAddress: 0x39fe001f,
	attachMethod: 0x37050003,
	attachData: 0x37010102,
	fileName: 0x3707001f,
	fileNameString8: 0x3707001e,
	fileNameShort: 0x3704001f,
	mimeType: 0x370e001f,
	contentId: 0x3712001f,
	hidden: 0x7ffe000b,
})

/** Holds the PSETID_Appointment property set GUID, which `appointmentStart` (long id 0x820D) belongs to. */
export const PSETID_APPOINTMENT = '00062002-0000-0000-c000-000000000046'

/** Encodes text as a NUL-terminated UTF-16LE `PT_UNICODE` stream. */
export function encodeUnicodeValue(text: string): Uint8Array {
	return new Uint8Array(Buffer.from(`${text}\0`, 'utf16le'))
}

/** Encodes the 8 value bytes of a fixed-size property: a little-endian 32-bit low and high word. */
export function encodeFixedValue(low: number, high = 0): Uint8Array {
	const bytes = new Uint8Array(8)
	const view = new DataView(bytes.buffer)
	view.setUint32(0, low >>> 0, true)
	view.setUint32(4, high >>> 0, true)
	return bytes
}

/** Encodes a date as the 8 value bytes of a `PT_SYSTIME` FILETIME: 100-ns ticks since 1601-01-01. */
export function encodeFileTimeValue(date: Date): Uint8Array {
	const ticks = (BigInt(date.getTime()) + 11644473600000n) * 10000n
	return encodeFixedValue(Number(ticks & 0xffffffffn), Number(ticks >> 32n))
}

/** Encodes a UUID string in the mixed-endian layout a Microsoft GUID stream stores. */
export function encodeMicrosoftUUID(text: string): Uint8Array {
	const hex = text.replaceAll('-', '')
	const bytes = Uint8Array.from({ length: 16 }, (_, index) =>
		Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
	)
	return Uint8Array.from(
		[3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15],
		(index) => bytes[index] ?? 0,
	)
}

/**
 * Collects the burner entries of a compound-file node list, flattened depth-first from index
 * `start`, and the indices of the list's own nodes among them.
 */
export function collectCompoundEntries(
	nodes: readonly CompoundNode[],
	start: number,
): { readonly children: readonly number[]; readonly entries: readonly MSGBurnerEntry[] } {
	const steps: Array<{
		readonly index: number
		readonly end: number
		readonly entries: readonly MSGBurnerEntry[]
	}> = []
	for (const node of nodes) {
		const index = steps.at(-1)?.end ?? start
		const bytes = node.bytes ?? new Uint8Array(0)
		const tree =
			node.children === undefined
				? { children: [], entries: [] }
				: collectCompoundEntries(node.children, index + 1)
		const entry: MSGBurnerEntry =
			node.children === undefined
				? {
						name: node.name,
						category: MSG_CATEGORY_DOCUMENT,
						length: bytes.length,
						provider: readPayload.bind(undefined, bytes),
					}
				: { name: node.name, category: MSG_CATEGORY_DIRECTORY, length: 0, children: tree.children }
		steps.push({ index, end: index + 1 + tree.entries.length, entries: [entry, ...tree.entries] })
	}
	return {
		children: steps.map((step) => step.index),
		entries: steps.flatMap((step) => step.entries),
	}
}

/** Builds a compound file whose root storage holds the given nodes, through `burnCFB`. */
export function buildCompoundFile(nodes: readonly CompoundNode[]): Uint8Array {
	const tree = collectCompoundEntries(nodes, 1)
	return burnCFB([
		{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, length: 0, children: tree.children },
		...tree.entries,
	])
}

/**
 * Builds the streams and storages of one MSG object: its property stream after a `headerSize`
 * header (32 for the top-level message, 24 for an embedded one, 8 for an attachment or a
 * recipient), its value streams, its recipient and attachment storages, its object storage, and
 * its raw nodes.
 */
export function buildMessageNodes(
	fixture: MessageFixture,
	headerSize: number,
): readonly CompoundNode[] {
	const properties = fixture.properties ?? []
	const stream = new Uint8Array(headerSize + 16 * properties.length)
	const view = new DataView(stream.buffer)
	for (const [index, [tag, value]] of properties.entries()) {
		view.setUint32(headerSize + index * 16, tag >>> 0, true)
		view.setUint32(headerSize + index * 16 + 4, 0x06, true)
		stream.set(value.subarray(0, 8), headerSize + index * 16 + 8)
	}
	return [
		{ name: '__properties_version1.0', bytes: stream },
		...(fixture.streams ?? []).map(([tag, bytes]) => ({
			name: `__substg1.0_${(tag >>> 0).toString(16).toUpperCase().padStart(8, '0')}`,
			bytes,
		})),
		...(fixture.recipients ?? []).map((recipient, index) => ({
			name: `__recip_version1.0_#${index.toString(16).toUpperCase().padStart(8, '0')}`,
			children: buildMessageNodes(recipient, 8),
		})),
		...(fixture.attachments ?? []).map((attachment, index) => ({
			name: `__attach_version1.0_#${index.toString(16).toUpperCase().padStart(8, '0')}`,
			children: buildMessageNodes(attachment, 8),
		})),
		...(fixture.object === undefined
			? []
			: [{ name: '__substg1.0_3701000D', children: buildMessageNodes(fixture.object, 24) }]),
		...(fixture.nodes ?? []),
	]
}

/** Builds a top-level `.msg` file from a message fixture. */
export function buildMessageFile(fixture: MessageFixture): Uint8Array {
	return buildCompoundFile(buildMessageNodes(fixture, 32))
}

/**
 * Builds an attachment that embeds a message: `PidTagAttachMethod` `afEmbeddedMessage` (5), the
 * given attachment streams, and the message as its object storage.
 */
export function embedMessage(
	message: MessageFixture,
	streams: ReadonlyArray<readonly [number, Uint8Array]> = [],
): MessageFixture {
	return {
		properties: [[PROPERTY_TAGS.attachMethod, encodeFixedValue(5)]],
		streams,
		object: message,
	}
}

/**
 * Builds an attachment that embeds a message whose property stream holds `stream` as given, in
 * place of the 24-byte header and entries {@link embedMessage} writes, beside the message's value
 * streams.
 */
export function embedPropertyStream(
	stream: Uint8Array,
	streams: ReadonlyArray<readonly [number, Uint8Array]> = [],
): MessageFixture {
	return {
		properties: [[PROPERTY_TAGS.attachMethod, encodeFixedValue(5)]],
		nodes: [
			{
				name: '__substg1.0_3701000D',
				children: [
					{ name: '__properties_version1.0', bytes: stream },
					...buildMessageNodes({ streams }, 0).filter(
						(node) => node.name !== '__properties_version1.0',
					),
				],
			},
		],
	}
}

/**
 * Builds a 1024-byte compound file whose header names sector 0 as its one FAT sector and as the
 * start of the directory chain, with each `[sector, next]` link written into that FAT and every
 * other link free.
 */
export function buildChainFile(links: ReadonlyArray<readonly [number, number]>): Uint8Array {
	const bytes = new Uint8Array(2 * MSG_SECTOR_SIZE).fill(0xff, MSG_SECTOR_SIZE)
	const view = new DataView(bytes.buffer)
	bytes.set(MSG_FILE_HEADER, 0)
	view.setUint8(30, MSG_S_BIG_BLOCK_MARK)
	view.setInt32(MSG_HEADER_BAT_COUNT_OFFSET, 1, true)
	view.setInt32(MSG_HEADER_PROPERTY_START_OFFSET, 0, true)
	view.setInt32(MSG_HEADER_BAT_START_OFFSET, 0, true)
	for (const [sector, next] of links) view.setInt32(MSG_SECTOR_SIZE + 4 * sector, next, true)
	return bytes
}

/**
 * Returns the byte offset of the FAT entry that holds the next link of `sector`, in a compound
 * file with 512-byte sectors whose header lists the FAT sector that holds that entry.
 */
export function locateFATEntry(bytes: Uint8Array, sector: number): number {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	const perSector = MSG_SECTOR_SIZE / 4
	const fat = view.getInt32(MSG_HEADER_BAT_START_OFFSET + 4 * Math.floor(sector / perSector), true)
	return (fat + 1) * MSG_SECTOR_SIZE + 4 * (sector % perSector)
}

/**
 * Returns a copy of a compound file with 512-byte sectors, and a length that a whole number of
 * sectors makes, whose first stream in regular sectors named `name` has its last link moved to a
 * sector appended at the file's end, which holds only the bytes that link needs.
 *
 * @remarks
 * Every byte of the input stays in place except the FAT entry that names the stream's last
 * sector, so a prefix of the input's length holds a link to the sector at the file's end and
 * none of its bytes. The stream's size must need two or more sectors.
 */
export function moveStreamTail(bytes: Uint8Array, name: string): Uint8Array {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	const label = Buffer.from(name, 'utf16le')
	const entry = requireValue(
		Array.from(
			{ length: bytes.length / MSG_DIRECTORY_ENTRY_SIZE },
			(_, index) => index * MSG_DIRECTORY_ENTRY_SIZE,
		).find(
			(offset) =>
				label.equals(bytes.subarray(offset, offset + label.length)) &&
				view.getUint32(offset + MSG_PROP_SIZE_OFFSET, true) >= MSG_MINI_STREAM_CUTOFF,
		),
		`no stream named ${name} sits in regular sectors`,
	)
	const size = view.getUint32(entry + MSG_PROP_SIZE_OFFSET, true)
	const count = Math.ceil(size / MSG_SECTOR_SIZE)
	const penultimate = Array.from({ length: count - 2 }).reduce<number>(
		(sector) => view.getInt32(locateFATEntry(bytes, sector), true),
		view.getInt32(entry + MSG_PROP_START_BLOCK_OFFSET, true),
	)
	const slot = locateFATEntry(bytes, penultimate)
	const source = (view.getInt32(slot, true) + 1) * MSG_SECTOR_SIZE
	const appended = bytes.length / MSG_SECTOR_SIZE - 1
	const linked = patchBytes(
		bytes,
		Array.from({ length: 4 }, (_, index) => [slot + index, (appended >>> (8 * index)) & 0xff]),
	)
	const tail = size - (count - 1) * MSG_SECTOR_SIZE
	return Uint8Array.from({ length: bytes.length + tail }, (_, index) =>
		index < bytes.length ? (linked[index] ?? 0) : (bytes[source + index - bytes.length] ?? 0),
	)
}

/**
 * Lists the naming cases of an embedding attachment, each row the case, the attachment's own
 * streams, the embedded message's subject, and the name the attachment reads.
 */
export const EMBEDDED_NAMES: ReadonlyArray<
	readonly [string, ReadonlyArray<readonly [number, Uint8Array]>, string | undefined, string]
> = Object.freeze([
	[
		'its long file name ahead of its short one, the subject, and the display name',
		[
			[PROPERTY_TAGS.fileName, encodeUnicodeValue('long.msg')],
			[PROPERTY_TAGS.fileNameShort, encodeUnicodeValue('SHORT.MSG')],
			[PROPERTY_TAGS.displayName, encodeUnicodeValue('Shown')],
		],
		'Topic',
		'long.msg',
	],
	[
		'its short file name ahead of the subject and the display name',
		[
			[PROPERTY_TAGS.fileNameShort, encodeUnicodeValue('SHORT.MSG')],
			[PROPERTY_TAGS.displayName, encodeUnicodeValue('Shown')],
		],
		'Topic',
		'SHORT.MSG',
	],
	[
		'the embedded subject with .msg ahead of the display name',
		[[PROPERTY_TAGS.displayName, encodeUnicodeValue('Shown')]],
		'Topic',
		'Topic.msg',
	],
	[
		'its display name with .msg when the embedded message has no subject',
		[[PROPERTY_TAGS.displayName, encodeUnicodeValue('Shown')]],
		undefined,
		'Shown.msg',
	],
	['the fallback name when nothing names it', [], undefined, FALLBACK_ATTACHMENT_NAME],
])

/** Encodes a string-stream fragment that holds one length-prefixed UTF-16LE name at an offset. */
export function encodeNameString(name: string, offset: number): Uint8Array {
	const text = new Uint8Array(Buffer.from(name, 'utf16le'))
	const bytes = new Uint8Array(offset + 4 + text.length)
	new DataView(bytes.buffer).setUint32(offset, text.length, true)
	bytes.set(text, offset + 4)
	return bytes
}

/**
 * Builds a `__nameid_version1.0` storage naming property `0x8000 + index` for each fixture: its
 * GUID stream lists each set apart from PS_MAPI and PS_PUBLIC_STRINGS once, its entry stream holds
 * a numeric entry (kind bit 0) for a `lid` and a string entry (kind bit 1) for a `name`, and its
 * string stream holds each name, length-prefixed and 4-byte aligned, unless `strings` replaces it.
 */
export function buildNameStorage(
	properties: readonly NamedPropertyFixture[],
	strings?: Uint8Array,
): CompoundNode {
	const sets = [...new Set(properties.map((property) => property.set))]
	const names = properties.map((property) =>
		property.name === undefined
			? new Uint8Array(0)
			: new Uint8Array(Buffer.from(property.name, 'utf16le')),
	)
	const sizes = names.map((name) => (name.length === 0 ? 0 : (4 + name.length + 3) & ~3))
	const offsets = sizes.map((_, index) =>
		sizes.slice(0, index).reduce((sum, size) => sum + size, 0),
	)
	const table = new Uint8Array(sizes.reduce((sum, size) => sum + size, 0))
	const entries = new Uint8Array(8 * properties.length)
	const view = new DataView(entries.buffer)
	for (const [index, property] of properties.entries()) {
		const offset = offsets[index] ?? 0
		const name = names[index] ?? new Uint8Array(0)
		const kind = property.name === undefined ? 0 : 1
		view.setUint32(index * 8, property.name === undefined ? (property.lid ?? 0) : offset, true)
		view.setUint16(index * 8 + 4, ((3 + sets.indexOf(property.set)) << 1) | kind, true)
		view.setUint16(index * 8 + 6, index, true)
		if (name.length > 0) {
			new DataView(table.buffer).setUint32(offset, name.length, true)
			table.set(name, offset + 4)
		}
	}
	return {
		name: '__nameid_version1.0',
		children: [
			{
				name: '__substg1.0_00020102',
				bytes: Uint8Array.from(sets.flatMap((set) => [...encodeMicrosoftUUID(set)])),
			},
			{ name: '__substg1.0_00030102', bytes: entries },
			{ name: '__substg1.0_00040102', bytes: strings ?? table },
		],
	}
}

/**
 * Describes a `.msg` file for {@link buildBurnFile}: sibling attachments that each embed a message,
 * under a root `__nameid_version1.0` storage that every embedded message's standalone burn copies.
 *
 * @remarks
 * - `embeddings` — the sibling attachments, each embedding a message whose property stream holds
 *   its 24-byte header alone
 * - `properties` — the byte length of each embedded message's property stream, written as zeros
 *   through {@link embedPropertyStream}; the 24-byte header when absent
 * - `named` — the byte length of the storage's string stream, beside its empty GUID and entry
 *   streams
 * - `empty` — the zero-length streams the storage carries beside those three
 * - `body` — the byte length of a `PidTagBody` stream the first embedded message carries; none
 *   when absent
 * - `codepage` — the `PidTagMessageCodepage` the root message carries; none when absent
 * - `storage` — the byte length of a `Contents` stream in the custom storage of an `afStorage`
 *   attachment after the embeddings; no such attachment when absent
 */
export interface BurnFixture {
	readonly embeddings: number
	readonly properties?: number
	readonly named: number
	readonly empty: number
	readonly body?: number
	readonly codepage?: number
	readonly storage?: number
}

/**
 * Lists pairs of {@link BurnFixture} files, each row a label, a file whose declared burn volume
 * equals 64 times its byte length, and the same file with its `body` or `storage` stream one byte
 * longer, which keeps the length because that stream stays inside the same 512-byte sectors.
 */
export const BURN_EDGES: ReadonlyArray<readonly [string, BurnFixture, BurnFixture]> = Object.freeze(
	[
		[
			'a body stream',
			{ embeddings: 128, named: 94108, empty: 0, body: 8576 },
			{ embeddings: 128, named: 94108, empty: 0, body: 8577 },
		],
		[
			'a body stream and a root codepage',
			{ embeddings: 128, named: 94092, empty: 0, body: 8576, codepage: 1252 },
			{ embeddings: 128, named: 94092, empty: 0, body: 8577, codepage: 1252 },
		],
		[
			'a body stream and property streams shorter than the 24-byte header',
			{ embeddings: 128, properties: 16, named: 94108, empty: 0, body: 8576 },
			{ embeddings: 128, properties: 16, named: 94108, empty: 0, body: 8577 },
		],
		[
			'a custom storage attachment',
			{ embeddings: 128, named: 94617, empty: 0, storage: 8680 },
			{ embeddings: 128, named: 94617, empty: 0, storage: 8681 },
		],
	],
)

/** Builds the `.msg` file a {@link BurnFixture} describes, through `buildMessageFile`. */
export function buildBurnFile(fixture: BurnFixture): Uint8Array {
	const storage = buildNameStorage([], new Uint8Array(fixture.named))
	const custom: MessageFixture = {
		properties: [[PROPERTY_TAGS.attachMethod, encodeFixedValue(6)]],
		object: { nodes: [{ name: 'Contents', bytes: new Uint8Array(fixture.storage ?? 0) }] },
	}
	return buildMessageFile({
		properties:
			fixture.codepage === undefined
				? []
				: [[PROPERTY_TAGS.messageCodepage, encodeFixedValue(fixture.codepage)]],
		attachments: [
			...Array.from({ length: fixture.embeddings }, (_, index) => {
				const streams: ReadonlyArray<readonly [number, Uint8Array]> =
					index === 0 && fixture.body !== undefined
						? [[PROPERTY_TAGS.body, new Uint8Array(fixture.body)]]
						: []
				return fixture.properties === undefined
					? embedMessage({ streams })
					: embedPropertyStream(new Uint8Array(fixture.properties), streams)
			}),
			...(fixture.storage === undefined ? [] : [custom]),
		],
		nodes: [
			{
				...storage,
				children: [
					...(storage.children ?? []),
					...Array.from({ length: fixture.empty }, (_, index) => ({
						name: `__substg1.0_${(0x1000 + index).toString(16).toUpperCase()}0102`,
						bytes: new Uint8Array(0),
					})),
				],
			},
		],
	})
}

/**
 * Computes the bytes the standalone burns of a {@link buildBurnFile} file write, from the
 * fixture's declared sizes alone.
 *
 * @remarks
 * Each embedded burn writes one directory record for its root entry, the embedded message's
 * property stream, the copied `__nameid_version1.0` storage, its three tables, and each of its
 * `empty` streams. Its streams carry the property stream widened from the 24-byte embedded header
 * to the 32-byte top-level one, a stream shorter than that header widened from 24 bytes, plus the
 * 16-byte codepage property when the root carries a codepage, and the `named` string bytes. The
 * first burn also writes the `body` stream and its record. The `afStorage` attachment's burn writes
 * three records, for its root entry, its 24-byte property stream, and its `Contents` stream, and
 * the stream bytes of both.
 */
export function computeBurnVolume(fixture: BurnFixture): number {
	const records = 6 + fixture.empty
	const properties =
		Math.max(fixture.properties ?? 24, 24) + (fixture.codepage === undefined ? 8 : 24)
	const body = fixture.body === undefined ? 0 : MSG_DIRECTORY_ENTRY_SIZE + fixture.body
	const storage =
		fixture.storage === undefined ? 0 : 3 * MSG_DIRECTORY_ENTRY_SIZE + 24 + fixture.storage
	return (
		fixture.embeddings * (records * MSG_DIRECTORY_ENTRY_SIZE + properties + fixture.named) +
		body +
		storage
	)
}

/**
 * Builds a `.msg` file whose root carries each given HTML source: the string PidTagHtml, the binary
 * PidTagHtml, PidTagRtfCompressed, and PidTagInternetCodepage in the root property stream.
 */
export function buildHTMLMessage(parts: {
	readonly bodyHTML?: string
	readonly html?: Uint8Array
	readonly compressedRTF?: Uint8Array
	readonly internetCodepage?: number
}): Uint8Array {
	const properties = new Uint8Array(48)
	const view = new DataView(properties.buffer)
	view.setUint32(32, 0x3fde0003, true)
	view.setUint32(36, 0x06, true)
	view.setInt32(40, parts.internetCodepage ?? 0, true)
	const text = parts.bodyHTML ?? ''
	const streams: ReadonlyArray<readonly [string, Uint8Array | undefined]> = [
		[
			'__substg1.0_1013001F',
			parts.bodyHTML === undefined
				? undefined
				: Uint8Array.from(
						Array.from({ length: text.length }, (_, index) => text.charCodeAt(index)).flatMap(
							(unit) => [unit & 0xff, unit >>> 8],
						),
					),
		],
		['__substg1.0_10130102', parts.html],
		['__substg1.0_10090102', parts.compressedRTF],
		['__properties_version1.0', parts.internetCodepage === undefined ? undefined : properties],
	]
	const present = streams.flatMap(([name, bytes]) => (bytes === undefined ? [] : [{ name, bytes }]))
	return burnCFB([
		{
			name: 'Root Entry',
			category: MSG_CATEGORY_ROOT,
			length: 0,
			children: present.map((_, index) => index + 1),
		},
		...present.map(({ name, bytes }) => ({
			name,
			category: MSG_CATEGORY_DOCUMENT,
			length: bytes.length,
			provider: () => bytes,
		})),
	])
}

// === Census

/** Names the format of a census input. */
export type CensusFormat = 'msg' | 'eml'

/**
 * Names how a census input reaches `new MSG` and `createMSG`.
 *
 * @remarks
 * - `plain` — the mutated bytes themselves
 * - `offset` — a view at a nonzero byte offset into a larger buffer
 * - `buffer` — a Node `Buffer` copy
 * - `arraybuffer` — a bare `ArrayBuffer` copy, which reads as raw `.msg` bytes
 * - `resized` — a view that its resizable buffer, shrunk before construction, leaves out of bounds
 * - `detached` — a view over a buffer transferred before construction
 * - `shrunk` — a view whose resizable buffer shrinks to nothing after construction
 */
export type CensusForm =
	| 'plain'
	| 'offset'
	| 'buffer'
	| 'arraybuffer'
	| 'resized'
	| 'detached'
	| 'shrunk'

/** Names what one public call did: returned, refused with `MSGError`, or threw anything else. */
export type CensusVerdict = 'returned' | 'refused' | 'thrown'

/**
 * Describes one seed the census mutates: its name, its format, its bytes, and, for `.msg`, the
 * offset of each directory record whose category byte is nonzero.
 */
export interface CensusSource {
	readonly name: string
	readonly format: CensusFormat
	readonly bytes: Uint8Array
	readonly records: readonly number[]
}

/**
 * Describes one census input drawn from a seed number.
 *
 * @remarks
 * - `bytes` — the mutated bytes `parseMIMEPart` reads, apart from the form `input` takes
 * - `depth` — the depth `parseMIMEPart` receives
 * - `release` — what `shrunk` runs after construction to shrink the input's buffer to nothing
 */
export interface CensusInput {
	readonly seed: number
	readonly source: string
	readonly format: CensusFormat
	readonly mutation: string
	readonly form: CensusForm
	readonly bytes: Uint8Array
	readonly input: MSGInput
	readonly depth: number
	readonly release?: () => void
}

/**
 * Records one public call on one census input: the call, the verdict, and, for a refusal, the
 * `MSGError` code, or, for a throw, the error's name, message, and top frames.
 *
 * @remarks
 * `level` is 0 for the input and one more for each embedded attachment whose bytes were parsed again.
 */
export interface CensusOutcome {
	readonly seed: number
	readonly format: CensusFormat
	readonly form: CensusForm
	readonly level: number
	readonly call: string
	readonly verdict: CensusVerdict
	readonly detail: string
}

/** Lists every public call the census drives, by the name its outcome records. */
export const CENSUS_CALLS: readonly string[] = Object.freeze([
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

/** Lists the census calls whose contract states a refusal the census inputs reach. */
export const CENSUS_REFUSALS: readonly string[] = Object.freeze([
	'construct',
	'create',
	'attachment(i)',
	'attachment(past)',
	'burn',
	'parseMIMEPart',
])

/**
 * Counts the seeds the gated census draws, from 1: past the first seed at which each control
 * mutation of the census claims reads red.
 */
export const CENSUS_SEEDS = 20_000

/** Sets the time a proof that builds and decodes inputs of hundreds of megabytes may take, in milliseconds. */
export const BOUND_BUDGET = 120_000

/** Counts the seeds one census block draws, so each block runs inside the default test budget. */
export const CENSUS_BLOCK_SEEDS = 1_000

/** Lists the `parseMIMEPart` depths the census passes in place of 0, each one the call refuses. */
export const CENSUS_DEPTHS: readonly number[] = Object.freeze([
	-1,
	1.5,
	Number.NaN,
	MIME_MAX_DEPTH + 1,
])

/**
 * Lists the 32-bit values the `.msg` mutator writes: small counts, sector and record edges, the
 * signed edge, and the CFB chain marks.
 */
export const CENSUS_WORDS: readonly number[] = Object.freeze([
	0, 1, 2, 7, 8, 15, 16, 23, 24, 31, 32, 63, 64, 127, 128, 511, 512, 4095, 4096, 4097, 0x7fffffff,
	0x80000000, 0xfffffffa, 0xfffffffd, 0xfffffffe, 0xffffffff,
])

/**
 * Lists the directory record fields the `.msg` mutator rewrites, weighted toward the size and start
 * fields: size, start, child, previous, next, category, and name length.
 */
export const CENSUS_RECORD_FIELDS: readonly number[] = Object.freeze([
	0x78, 0x78, 0x78, 0x74, 0x74, 0x4c, 0x44, 0x48, 0x42, 0x40,
])

/** Lists the CFB header fields the `.msg` mutator rewrites, the 16-bit sector shifts first. */
export const CENSUS_HEADER_FIELDS: readonly number[] = Object.freeze([
	0x1e, 0x20, 0x2c, 0x30, 0x38, 0x3c, 0x40, 0x44, 0x48, 0x4c, 0x50,
])

/** Matches the directory record names the `.msg` mutator rewrites twice as often as the rest. */
export const CENSUS_NAMED_RECORDS =
	/^(?:__properties|__substg1\.0_3701|__attach|__recip|__nameid|Root Entry|__substg1\.0_000[234])/u

/**
 * Lists the header lines the `.eml` mutator inserts or writes over: malformed and extended
 * parameters, boundaries, charsets, transfer encodings, encoded words, and address lists.
 */
export const CENSUS_HEADER_LINES: readonly string[] = Object.freeze([
	"Content-Type: multipart/mixed; boundary*=utf-8''a%0Ab",
	"Content-Type: multipart/mixed; boundary*=utf-8''%ZZ%",
	"Content-Type: multipart/mixed; boundary*0*=utf-8''a%; boundary*1*=%0",
	'Content-Type: multipart/mixed; boundary=""',
	`Content-Type: multipart/mixed; boundary="${'x'.repeat(200)}"`,
	'Content-Type: multipart/mixed; boundary="--"',
	'Content-Type: multipart/mixed; boundary="outer"',
	'Content-Type: multipart/related; boundary="alt"; type="text/html"',
	'Content-Type: message/rfc822',
	'Content-Type: message/global',
	'Content-Type: text/plain; charset="utf-16"',
	'Content-Type: text/plain; charset="utf-32"',
	'Content-Type: text/plain; charset="x-unknown"',
	'Content-Type: text/html; charset=utf-7',
	'Content-Type: ;;;',
	'Content-Type: multipart/',
	'Content-Transfer-Encoding: base64',
	'Content-Transfer-Encoding: quoted-printable',
	'Content-Transfer-Encoding: x-uuencode',
	'Content-Transfer-Encoding: 8bit',
	"Content-Disposition: attachment; filename*=utf-8''%E2%28%A1",
	"Content-Disposition: attachment; filename*=x-bogus''%41",
	"Content-Disposition: attachment; filename*0*=utf-8''a; filename*2=c",
	'Content-ID: <<<>>>',
	`Content-ID: <${'a'.repeat(1000)}@example.com>`,
	'Subject: =?utf-8?B?****?=',
	'Subject: =?unknown?Q?abc?= =?utf-8?Q?=FF=FE?=',
	'Subject: =?utf-16?B?2D3eAA==?=',
	'Subject: =?utf-8*en?Q?abc?=',
	'From: "unterminated <ada@example.com>',
	`To: ${'a@b, '.repeat(200)}`,
	`X-Long: ${'=?utf-8?Q?a?= '.repeat(300)}`,
])

/** Lists the body lines the `.eml` mutator inserts: delimiter shapes and quoted-printable and Base64 fragments. */
export const CENSUS_BODY_LINES: readonly string[] = Object.freeze([
	'--outer',
	'--outer--',
	'--alt',
	'--inner',
	'--',
	'--outer  \t',
	'=',
	'=\r',
	'=XX',
	'====',
	'\u0000',
	'begin 644 file',
	'AAAA====AAAA',
	'',
])

/**
 * Holds the nested `.eml` sample the census mutates: a `multipart/alternative` text and HTML pair,
 * an enclosed `message/rfc822` with a continued `boundary` and a Base64 part, and a
 * `multipart/digest`, between a preamble and an epilogue.
 */
export const CENSUS_NESTED_EML = [
	'From: Ada Example <ada@example.com>',
	'Subject: =?utf-8?B?UXVhcnRlcmx5?= figures',
	'MIME-Version: 1.0',
	'Content-Type: multipart/mixed; boundary="outer"',
	'',
	'preamble',
	'--outer',
	'Content-Type: multipart/alternative; boundary="alt"',
	'',
	'--alt',
	'Content-Type: text/plain; charset=iso-8859-2',
	'Content-Transfer-Encoding: quoted-printable',
	'',
	'Totals =C3=A9 here=',
	' continued',
	'--alt',
	'Content-Type: text/html; charset=utf-8',
	'Content-Transfer-Encoding: base64',
	'',
	'PHA+VG90YWxzPC9wPg==',
	'--alt--',
	'--outer',
	'Content-Type: message/rfc822',
	"Content-Disposition: attachment; filename*=utf-8''figures%20Q1.eml",
	'',
	'From: Grace <grace@example.com>',
	'Subject: Inner',
	'Content-Type: multipart/mixed; boundary*0="in"; boundary*1="ner"',
	'',
	'--inner',
	'Content-Type: application/octet-stream; name="data.bin"',
	'Content-Transfer-Encoding: base64',
	'Content-ID: <data@example.com>',
	'',
	'AAECAwQFBgc=',
	'--inner--',
	'--outer',
	'Content-Type: multipart/digest; boundary="dig"',
	'',
	'--dig',
	'',
	'Subject: Digest entry',
	'',
	'Entry body',
	'--dig--',
	'--outer--',
	'epilogue',
].join('\r\n')

/** Picks one member of a non-empty list with a seeded random source. */
export function pickCensusItem<T>(random: () => number, items: readonly T[]): T {
	return requireValue(
		items[Math.floor(random() * items.length)],
		'the census picks from an empty list',
	)
}

/**
 * Collects the FAT sector numbers of a compound file with 512-byte sectors: the header's 109 slots,
 * then 127 per DIFAT sector along the DIFAT chain, up to the FAT sector count the header states.
 */
export function collectFATSectors(bytes: Uint8Array): readonly number[] {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	const perSector = MSG_SECTOR_SIZE / 4 - 1
	const count = Math.min(
		view.getInt32(MSG_HEADER_BAT_COUNT_OFFSET, true),
		Math.floor(bytes.length / MSG_SECTOR_SIZE),
	)
	const header = Array.from({ length: Math.max(0, Math.min(109, count)) }, (_, slot) =>
		view.getInt32(MSG_HEADER_BAT_START_OFFSET + 4 * slot, true),
	)
	// One record per DIFAT sector walked, carrying the FAT sectors listed so far.
	const steps: Array<{
		readonly next: number
		readonly sectors: readonly number[]
		readonly total: number
	}> = []
	while (steps.length < count) {
		const difat = steps.at(-1)?.next ?? view.getInt32(MSG_HEADER_XBAT_START_OFFSET, true)
		const total = steps.at(-1)?.total ?? header.length
		if (difat < 0 || total >= count || (difat + 2) * MSG_SECTOR_SIZE > bytes.length) break
		const sectors = Array.from({ length: Math.min(perSector, count - total) }, (_, slot) =>
			view.getInt32((difat + 1) * MSG_SECTOR_SIZE + 4 * slot, true),
		)
		steps.push({
			next: view.getInt32((difat + 1) * MSG_SECTOR_SIZE + 4 * perSector, true),
			sectors,
			total: total + sectors.length,
		})
	}
	return [...header, ...steps.flatMap((step) => step.sectors)]
}

/**
 * Collects the sectors of a chain in a compound file with 512-byte sectors, from `start` through at
 * most `limit` links, stopping at a mark or a link the FAT does not hold.
 */
export function collectChainSectors(
	bytes: Uint8Array,
	start: number,
	limit: number,
): readonly number[] {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	const fat = collectFATSectors(bytes)
	const perTable = MSG_SECTOR_SIZE / 4
	// One record per sector walked, carrying the link the FAT holds for it.
	const steps: Array<{ readonly sector: number; readonly next: number }> = []
	while (steps.length < limit) {
		const sector = steps.at(-1)?.next ?? start
		if (sector < 0) break
		const table = fat[Math.floor(sector / perTable)]
		const offset =
			table === undefined ? -1 : (table + 1) * MSG_SECTOR_SIZE + 4 * (sector % perTable)
		steps.push({
			sector,
			next: offset >= 0 && offset + 4 <= view.byteLength ? view.getInt32(offset, true) : -2,
		})
	}
	return steps.map((step) => step.sector)
}

/**
 * Collects the offset of every directory record in the directory chain of a compound file with
 * 512-byte sectors, so record `i` sits at index `i`.
 */
export function collectDirectoryOffsets(bytes: Uint8Array): readonly number[] {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	const perSector = MSG_SECTOR_SIZE / MSG_DIRECTORY_ENTRY_SIZE
	return collectChainSectors(
		bytes,
		view.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true),
		bytes.length / MSG_SECTOR_SIZE,
	)
		.flatMap((sector) =>
			Array.from(
				{ length: perSector },
				(_, index) => (sector + 1) * MSG_SECTOR_SIZE + index * MSG_DIRECTORY_ENTRY_SIZE,
			),
		)
		.filter((offset) => offset + MSG_DIRECTORY_ENTRY_SIZE <= bytes.length)
}

/**
 * Collects the offset of every directory record whose category byte is nonzero, in a compound file
 * with 512-byte sectors.
 */
export function collectDirectoryRecords(bytes: Uint8Array): readonly number[] {
	return collectDirectoryOffsets(bytes).filter(
		(offset) => bytes[offset + MSG_PROP_CATEGORY_OFFSET] !== 0,
	)
}

/** Reads the name a directory record holds, cut at the record's name length. */
export function readRecordName(bytes: Uint8Array, offset: number): string {
	const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(
		offset + MSG_PROP_NAME_SIZE_OFFSET,
		true,
	)
	return Buffer.from(
		bytes.subarray(offset, offset + Math.max(0, Math.min(64, length) - 2)),
	).toString('utf16le')
}

/**
 * Builds the crafted `.msg` file the census mutates beside the fixtures: a root with no codepage, a
 * Unicode subject, a recipient, and a `__nameid_version1.0` storage; two attachments that embed a
 * message, the second in codepage 1252 embedding a third; one attachment that embeds a message whose
 * property stream holds 16 bytes and inherits no codepage; and one data attachment.
 */
export function buildCensusMessage(): Uint8Array {
	return buildMessageFile({
		streams: [[PROPERTY_TAGS.subject, encodeUnicodeValue('Root')]],
		recipients: [
			{
				properties: [[PROPERTY_TAGS.recipientType, encodeFixedValue(1)]],
				streams: [
					[PROPERTY_TAGS.displayName, encodeUnicodeValue('Ada Example')],
					[PROPERTY_TAGS.smtpAddress, encodeUnicodeValue('ada@example.com')],
				],
			},
		],
		attachments: [
			embedMessage({
				streams: [
					[PROPERTY_TAGS.subjectString8, asciiBytes('First\0')],
					[PROPERTY_TAGS.body, encodeUnicodeValue('Body of First')],
				],
			}),
			embedMessage({
				properties: [[PROPERTY_TAGS.messageCodepage, encodeFixedValue(1252)]],
				streams: [
					[PROPERTY_TAGS.subjectString8, asciiBytes('Second\0')],
					[PROPERTY_TAGS.body, encodeUnicodeValue('Body of Second')],
				],
				attachments: [
					embedMessage({ streams: [[PROPERTY_TAGS.subjectString8, asciiBytes('Inner\0')]] }),
				],
			}),
			embedPropertyStream(new Uint8Array(16), [
				[PROPERTY_TAGS.subject, encodeUnicodeValue('Short')],
			]),
			{
				properties: [[PROPERTY_TAGS.attachMethod, encodeFixedValue(1)]],
				streams: [
					[PROPERTY_TAGS.attachData, new Uint8Array(300).fill(0x42)],
					[PROPERTY_TAGS.fileName, encodeUnicodeValue('figures.bin')],
				],
			},
		],
		nodes: [
			buildNameStorage([{ set: PSETID_APPOINTMENT, lid: 0x820d }], new Uint8Array(32).fill(0x41)),
		],
	})
}

/**
 * Collects the census seeds: the four `.msg` fixtures, the crafted {@link buildCensusMessage} file,
 * `tests/fixtures/related.eml`, and {@link CENSUS_NESTED_EML}.
 */
export function collectCensusSources(): readonly CensusSource[] {
	const messages = [
		...['attachmentFiles.msg', 'msgInMsg.msg', 'test.msg', 'unicode1.msg'].map(
			(name) => [name, readFixture(name)] as const,
		),
		['census.msg', buildCensusMessage()] as const,
	]
	return [
		...messages.map(([name, bytes]) => ({
			name,
			format: 'msg' as const,
			bytes,
			records: collectDirectoryRecords(bytes),
		})),
		{
			name: 'related.eml',
			format: 'eml',
			bytes: new Uint8Array(readFileSync(join(WORKSPACE_ROOT, 'tests', 'fixtures', 'related.eml'))),
			records: [],
		},
		{ name: 'nested.eml', format: 'eml', bytes: asciiBytes(CENSUS_NESTED_EML), records: [] },
	]
}

// one mutation round: little-endian byte edits, its note, and where it cuts the file
interface CensusRound {
	readonly edits: ReadonlyArray<readonly [number, number]>
	readonly note: string
	readonly cut?: number
}

function encodeWordEdits(
	offset: number,
	value: number,
	width: number,
): ReadonlyArray<readonly [number, number]> {
	return Array.from({ length: width }, (_, index) => [
		offset + index,
		(value >>> (8 * index)) & 0xff,
	])
}

// a past-the-file link: the last FAT link of a stream in regular sectors names a sector the file
// lacks, or the start does when the stream needs one sector
function drawLinkRound(random: () => number, source: CensusSource): CensusRound {
	const { bytes, records } = source
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	const streams = records.filter((offset) => {
		const size = view.getUint32(offset + MSG_PROP_SIZE_OFFSET, true)
		return (
			bytes[offset + MSG_PROP_CATEGORY_OFFSET] === MSG_CATEGORY_DOCUMENT &&
			size >= MSG_MINI_STREAM_CUTOFF &&
			size <= bytes.length
		)
	})
	if (streams.length === 0) return { edits: [], note: 'link:none' }
	const record = pickCensusItem(random, streams)
	const size = view.getUint32(record + MSG_PROP_SIZE_OFFSET, true)
	const sectors = collectChainSectors(
		bytes,
		view.getInt32(record + MSG_PROP_START_BLOCK_OFFSET, true),
		Math.ceil(size / MSG_SECTOR_SIZE),
	)
	const past = Math.ceil(bytes.length / MSG_SECTOR_SIZE) - 1 + Math.floor(random() * 3)
	const penultimate = sectors.at(-2)
	return {
		edits: encodeWordEdits(
			penultimate === undefined
				? record + MSG_PROP_START_BLOCK_OFFSET
				: locateFATEntry(bytes, penultimate),
			past,
			4,
		),
		note: `link@${record}=${past}`,
	}
}

// a mini link past the root entry's size: a mini stream starts in the container's spare bytes, or
// past its chain, and the file is cut inside that mini sector half the time
function drawMiniRound(random: () => number, source: CensusSource): CensusRound {
	const { bytes, records } = source
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	const root = records[0]
	if (root === undefined) return { edits: [], note: 'mini:none' }
	const rootSize = view.getUint32(root + MSG_PROP_SIZE_OFFSET, true)
	const container = collectChainSectors(
		bytes,
		view.getInt32(root + MSG_PROP_START_BLOCK_OFFSET, true),
		Math.ceil(rootSize / MSG_SECTOR_SIZE),
	)
	const minis = records.filter((offset) => {
		const size = view.getUint32(offset + MSG_PROP_SIZE_OFFSET, true)
		return (
			offset !== root &&
			bytes[offset + MSG_PROP_CATEGORY_OFFSET] === MSG_CATEGORY_DOCUMENT &&
			size > 0 &&
			size < MSG_MINI_STREAM_CUTOFF
		)
	})
	const last = container.at(-1)
	if (minis.length === 0 || last === undefined) return { edits: [], note: 'mini:none' }
	const record = pickCensusItem(random, minis)
	const first = Math.ceil(rootSize / MSG_MINI_SECTOR_SIZE)
	const spare = (container.length * MSG_SECTOR_SIZE) / MSG_MINI_SECTOR_SIZE - first
	const target = first + Math.floor(random() * Math.max(1, spare))
	const cut =
		(last + 1) * MSG_SECTOR_SIZE +
		((target * MSG_MINI_SECTOR_SIZE) % MSG_SECTOR_SIZE) +
		1 +
		Math.floor(random() * (MSG_MINI_SECTOR_SIZE - 1))
	const note = `mini@${record}=${target}`
	return random() < 0.5
		? { edits: encodeWordEdits(record + MSG_PROP_START_BLOCK_OFFSET, target, 4), note }
		: {
				edits: encodeWordEdits(record + MSG_PROP_START_BLOCK_OFFSET, target, 4),
				note: `${note} cut@${cut}`,
				cut,
			}
}

function drawMSGRound(random: () => number, source: CensusSource): CensusRound {
	const { bytes, records } = source
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	const roll = random()
	if (roll < 0.5 && records.length > 0) {
		const named = records.filter((offset) =>
			CENSUS_NAMED_RECORDS.test(readRecordName(bytes, offset)),
		)
		const offset = pickCensusItem(random, random() < 0.5 && named.length > 0 ? named : records)
		const field = pickCensusItem(random, CENSUS_RECORD_FIELDS)
		const current = view.getUint32(offset + field, true)
		const relative = [
			current - 1,
			current + 1,
			current - 8,
			current + 8,
			current >>> 1,
			current & ~15,
			current - 16,
		]
		const count = records.length
		const value = pickCensusItem(random, [
			...CENSUS_WORDS,
			...relative,
			...relative,
			count - 1,
			count,
			count + 1,
			Math.floor(random() * count),
		])
		return {
			edits: encodeWordEdits(offset + field, value, field === 0x42 ? 1 : field === 0x40 ? 2 : 4),
			note: `entry@${offset}+0x${field.toString(16)}=${value >>> 0}`,
		}
	}
	if (roll < 0.6) {
		const field = pickCensusItem(random, CENSUS_HEADER_FIELDS)
		const value = pickCensusItem(random, CENSUS_WORDS)
		return {
			edits: encodeWordEdits(field, value, field === 0x1e || field === 0x20 ? 2 : 4),
			note: `header+0x${field.toString(16)}=${value >>> 0}`,
		}
	}
	if (roll < 0.78) {
		const offset =
			MSG_SECTOR_SIZE + 4 * Math.floor(random() * ((bytes.length - MSG_SECTOR_SIZE) / 4))
		const value = pickCensusItem(random, CENSUS_WORDS)
		return { edits: encodeWordEdits(offset, value, 4), note: `u32@${offset}=${value >>> 0}` }
	}
	if (roll < 0.86) {
		const offset = Math.floor(random() * bytes.length)
		return { edits: [[offset, Math.floor(random() * 256)]], note: `byte@${offset}` }
	}
	if (roll < 0.91) return drawLinkRound(random, source)
	if (roll < 0.96) return drawMiniRound(random, source)
	const cut = Math.floor(random() * bytes.length)
	return { edits: [], note: `truncate@${cut}`, cut }
}

/**
 * Mutates a `.msg` census seed in one to three rounds, each one of: a directory record field, a
 * header field, an aligned 32-bit word, or a byte rewritten; a past-the-file link; a mini link past
 * the root entry's size; or a cut. Returns the mutated copy, cut at the shortest cut, and its notes.
 */
export function mutateCensusMSG(
	random: () => number,
	source: CensusSource,
): { readonly bytes: Uint8Array; readonly mutation: string } {
	const rounds = Array.from({ length: 1 + Math.floor(random() * 3) }, () =>
		drawMSGRound(random, source),
	)
	const edited = patchBytes(
		source.bytes,
		rounds.flatMap((round) => round.edits),
	)
	const cuts = rounds.flatMap((round) => (round.cut === undefined ? [] : [round.cut]))
	return {
		bytes: cuts.length === 0 ? edited : edited.slice(0, Math.min(...cuts)),
		mutation: rounds.map((round) => round.note).join(' '),
	}
}

function applyEMLRound(
	random: () => number,
	lines: readonly string[],
): { readonly lines: readonly string[]; readonly note: string } {
	const roll = random()
	const at = Math.floor(random() * lines.length)
	if (roll < 0.35) {
		const line = pickCensusItem(random, CENSUS_HEADER_LINES)
		const target = lines.findIndex(
			(text, index) => index >= at && /^Content-|^Subject|^From/iu.test(text),
		)
		const index = target === -1 ? at : target
		return {
			lines: lines.toSpliced(index, random() < 0.5 ? 1 : 0, line),
			note: `header@${index}:${line.slice(0, 40)}`,
		}
	}
	if (roll < 0.5) {
		return {
			lines: lines.toSpliced(at, 0, pickCensusItem(random, CENSUS_BODY_LINES)),
			note: `bodyline@${at}`,
		}
	}
	if (roll < 0.62) return { lines: lines.toSpliced(at, 1), note: `delete@${at}` }
	if (roll < 0.72) {
		const count = 1 + Math.floor(random() * 50)
		return {
			lines: lines.toSpliced(at, 0, ...Array.from({ length: count }, () => lines[at] ?? '')),
			note: `repeat@${at}x${count}`,
		}
	}
	if (roll < 0.8) {
		return {
			lines: [
				'From: wrap@example.com',
				'Content-Type: multipart/mixed; boundary="w"',
				'',
				'--w',
				'Content-Type: message/rfc822',
				'',
				...lines,
				'--w--',
			],
			note: 'wrap',
		}
	}
	if (roll < 0.95) {
		const line = lines[at] ?? ''
		const position = Math.floor(random() * (line.length + 1))
		const changed = `${line.slice(0, position)}${String.fromCharCode(Math.floor(random() * 256))}${line.slice(position + 1)}`
		return { lines: lines.toSpliced(at, 1, changed), note: `char@${at}:${position}` }
	}
	const length = Math.floor(random() * lines.length)
	return { lines: lines.slice(0, length), note: `truncate@${length}` }
}

/**
 * Mutates an `.eml` census seed, read as Latin-1 lines, in one to three rounds, each one of: a
 * {@link CENSUS_HEADER_LINES} line written over or inserted, a {@link CENSUS_BODY_LINES} line
 * inserted, a line deleted or repeated, the message wrapped in a `message/rfc822` part, a character
 * replaced, or the lines cut. Returns the mutated bytes and the round notes.
 */
export function mutateCensusEML(
	random: () => number,
	source: CensusSource,
): { readonly bytes: Uint8Array; readonly mutation: string } {
	const mutated = Array.from({ length: 1 + Math.floor(random() * 3) }).reduce<{
		readonly lines: readonly string[]
		readonly notes: readonly string[]
	}>(
		(state) => {
			const round = applyEMLRound(random, state.lines)
			return { lines: round.lines, notes: [...state.notes, round.note] }
		},
		{ lines: Buffer.from(source.bytes).toString('latin1').split('\r\n'), notes: [] },
	)
	return {
		bytes: new Uint8Array(Buffer.from(mutated.lines.join('\r\n'), 'latin1')),
		mutation: mutated.notes.join(' '),
	}
}

function wrapCensusView(format: CensusFormat, view: Uint8Array): MSGInput {
	return format === 'eml' ? { bytes: view, name: 'message.eml' } : view
}

/**
 * Draws the {@link CensusForm} a census input takes and builds the input in it, wrapping the view of
 * an `.eml` in an `EmailInput` named `message.eml`; the `shrunk` form returns its `release`.
 */
export function formCensusInput(
	random: () => number,
	bytes: Uint8Array,
	format: CensusFormat,
): { readonly form: CensusForm; readonly input: MSGInput; readonly release?: () => void } {
	const roll = random()
	const form: CensusForm =
		roll < 0.5
			? 'plain'
			: roll < 0.65
				? 'offset'
				: roll < 0.78
					? 'buffer'
					: roll < 0.86
						? 'arraybuffer'
						: roll < 0.91
							? 'resized'
							: roll < 0.96
								? 'detached'
								: 'shrunk'
	if (form === 'arraybuffer') return { form, input: toArrayBuffer(bytes) }
	const wrap = wrapCensusView.bind(undefined, format)
	if (form === 'resized' || form === 'shrunk') {
		const offset = form === 'resized' ? 37 : 0
		const buffer = new ArrayBuffer(offset + bytes.length, {
			maxByteLength: offset + bytes.length,
		})
		const view = new Uint8Array(buffer, offset, bytes.length)
		view.set(bytes)
		if (form === 'resized') {
			buffer.resize(0)
			return { form, input: wrap(view) }
		}
		return { form, input: wrap(view), release: () => buffer.resize(0) }
	}
	if (form === 'detached') {
		const copy = new Uint8Array(bytes)
		copy.buffer.transfer()
		return { form, input: wrap(copy) }
	}
	return {
		form,
		input: wrap(
			form === 'offset'
				? withByteOffset(bytes, 37)
				: form === 'buffer'
					? Buffer.from(bytes)
					: bytes,
		),
	}
}

/**
 * Draws the census input of one seed number from the sources: a `.msg` seed six times in ten, else an
 * `.eml` one, mutated by {@link mutateCensusMSG} or {@link mutateCensusEML}, a `parseMIMEPart` depth
 * that is 0 nine times in ten and else one of {@link CENSUS_DEPTHS}, and a form from
 * {@link formCensusInput}. The same seed number draws the same input on every run.
 */
export function drawCensusInput(sources: readonly CensusSource[], seed: number): CensusInput {
	const random = seededRandom(seed * 2654435761)
	const format: CensusFormat = random() < 0.6 ? 'msg' : 'eml'
	const source = pickCensusItem(
		random,
		sources.filter((each) => each.format === format),
	)
	const mutated =
		format === 'msg' ? mutateCensusMSG(random, source) : mutateCensusEML(random, source)
	const depth = random() < 0.9 ? 0 : pickCensusItem(random, CENSUS_DEPTHS)
	return {
		seed,
		source: source.name,
		format,
		mutation: mutated.mutation,
		bytes: mutated.bytes,
		depth,
		...formCensusInput(random, mutated.bytes, format),
	}
}

function describeCensusThrow(error: unknown): string {
	if (!(error instanceof Error)) return String(error)
	const frames = (error.stack ?? '')
		.split('\n')
		.slice(1, 4)
		.map((line) => line.trim())
		.join(' < ')
	return `${error.name}: ${error.message.slice(0, 160)} | ${frames}`
}

function recordCensusCall(
	input: CensusInput,
	level: number,
	call: string,
	result: Result<unknown>,
): CensusOutcome {
	const base = { seed: input.seed, format: input.format, form: input.form, level, call }
	if (result.success) return { ...base, verdict: 'returned', detail: '' }
	return isMSGError(result.error)
		? { ...base, verdict: 'refused', detail: result.error.code }
		: { ...base, verdict: 'thrown', detail: describeCensusThrow(result.error) }
}

function collectInstanceOutcomes(
	input: CensusInput,
	instance: MSGInterface,
	level: number,
): readonly CensusOutcome[] {
	const messages = attempt(() => instance.chain.messages)
	const fields = attempt(() => instance.fields)
	const listed = fields.success ? (fields.value?.attachments ?? []) : []
	const attachments = listed
		.slice(0, 40)
		.map((attachment, index) => [attachment, attempt(() => instance.attachment(index))] as const)
	const past = attempt(() => instance.attachment(listed.length))
	const burned = attempt(() => instance.burn())
	const shown = messages.success ? messages.value.slice(0, 20) : []
	return [
		recordCensusCall(input, level, 'chain', messages),
		recordCensusCall(input, level, 'fields', fields),
		...attachments.map(([, result]) => recordCensusCall(input, level, 'attachment(i)', result)),
		recordCensusCall(input, level, 'attachment(past)', past),
		recordCensusCall(input, level, 'burn', burned),
		...shown.flatMap((message) => [
			recordCensusCall(
				input,
				level,
				'renderMessageHTML',
				attempt(() => renderMessageHTML(message, () => 'about:blank')),
			),
			recordCensusCall(
				input,
				level,
				'renderMessageText',
				attempt(() => renderMessageText(message)),
			),
		]),
		...attachments.flatMap(([attachment, result]) =>
			attachment.embedded === true && result.success
				? collectEmbeddedOutcomes(input, result.value.bytes, level + 1)
				: [],
		),
	]
}

function collectEmbeddedOutcomes(
	input: CensusInput,
	bytes: Uint8Array,
	level: number,
): readonly CensusOutcome[] {
	const constructed = attempt(() => new MSG(bytes))
	return [
		recordCensusCall(input, level, 'construct', constructed),
		...(constructed.success ? collectInstanceOutcomes(input, constructed.value, level) : []),
	]
}

/**
 * Drives every public call on one census input and records each outcome: `new MSG` and `createMSG`
 * on the input in its form, then, on a constructed instance, `chain`, `fields`, `attachment` at each
 * listed index up to 40 and one past them, `burn`, and both renderers on up to 20 messages, and for an
 * `.eml`, `parseMIMEPart` at the input's depth with `extractMessage` and `collectMessages` on its
 * part. The bytes of each embedded attachment construct again, and every call repeats on that
 * instance one level deeper.
 *
 * @remarks
 * A `createMSG` failure records as a refusal. The `shrunk` form shrinks its buffer after both
 * constructions and before the instance's calls.
 */
export function collectCensusOutcomes(input: CensusInput): readonly CensusOutcome[] {
	const constructed = attempt(() => new MSG(input.input))
	const created = attempt(() => {
		const result = createMSG(input.input)
		if (!result.success) throw result.error
		return result.value
	})
	input.release?.()
	const part =
		input.format === 'eml' ? attempt(() => parseMIMEPart(input.bytes, input.depth)) : undefined
	return [
		recordCensusCall(input, 0, 'construct', constructed),
		recordCensusCall(input, 0, 'create', created),
		...(constructed.success ? collectInstanceOutcomes(input, constructed.value, 0) : []),
		...(part === undefined ? [] : [recordCensusCall(input, 0, 'parseMIMEPart', part)]),
		...(part?.success === true
			? [
					recordCensusCall(
						input,
						0,
						'extractMessage',
						attempt(() => extractMessage(part.value)),
					),
					recordCensusCall(
						input,
						0,
						'collectMessages',
						attempt(() => collectMessages(part.value)),
					),
				]
			: []),
	]
}

/** Counts the outcomes of each census call by verdict, with a row for every {@link CENSUS_CALLS} member. */
export function tallyCensusOutcomes(
	outcomes: readonly CensusOutcome[],
): ReadonlyMap<string, Readonly<Record<CensusVerdict, number>>> {
	return new Map(
		CENSUS_CALLS.map((call) => {
			const own = outcomes.filter((outcome) => outcome.call === call)
			return [
				call,
				{
					returned: own.filter((outcome) => outcome.verdict === 'returned').length,
					refused: own.filter((outcome) => outcome.verdict === 'refused').length,
					thrown: own.filter((outcome) => outcome.verdict === 'thrown').length,
				},
			] as const
		}),
	)
}

// === Volume

/**
 * Encodes `head`, then `count` units, then `tail` as UTF-8 into one buffer sized in a first pass, so
 * an input of hundreds of megabytes builds without a list of its units.
 */
export function encodeRepeated(
	head: string,
	count: number,
	unit: (index: number) => string,
	tail: string,
): Uint8Array {
	const encoder = new TextEncoder()
	let length = encoder.encode(head).length + encoder.encode(tail).length
	for (let index = 0; index < count; index++) length += encoder.encode(unit(index)).length
	const bytes = new Uint8Array(length)
	let offset = encoder.encodeInto(head, bytes).written
	for (let index = 0; index < count; index++) {
		offset += encoder.encodeInto(unit(index), bytes.subarray(offset)).written
	}
	encoder.encodeInto(tail, bytes.subarray(offset))
	return bytes
}

/**
 * Builds a `.msg` file whose root holds a 32-byte property stream of zeros and one stream of the
 * given name and bytes, through `burnCFB`.
 */
export function buildStreamMessage(name: string, stream: Uint8Array): Uint8Array {
	return burnCFB([
		{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, length: 0, children: [1, 2] },
		{
			name: '__properties_version1.0',
			category: MSG_CATEGORY_DOCUMENT,
			length: 32,
			provider: () => new Uint8Array(32),
		},
		{ name, category: MSG_CATEGORY_DOCUMENT, length: stream.length, provider: () => stream },
	])
}

/**
 * Builds an `LZFu` compressed RTF body that decompresses to `raw` bytes rounded up to a multiple of
 * 17: groups of eight 17-byte dictionary references, each 2048 ring positions away from the write
 * position, closed by the end reference whose offset is the write position (MS-OXRTFCP § 2.2.3.1).
 */
export function buildExpandingRTF(raw: number): Uint8Array {
	const references = Math.ceil(raw / 17)
	const written = references * 17
	const end = (RTF_DICTIONARY.length + written) % 4096
	const closing = [end >>> 4, (end & 0x0f) << 4]
	const groups = Array.from({ length: Math.ceil(references / 8) }, (_, group) => {
		const tokens = Math.min(8, references - group * 8)
		return [
			((1 << tokens) - 1) | (tokens < 8 ? 1 << tokens : 0),
			...Array.from(Array(tokens).keys(), (token) => {
				const position = (RTF_DICTIONARY.length + (group * 8 + token) * 17) % 4096
				const offset = (position + 2048) % 4096
				return [offset >>> 4, ((offset & 0x0f) << 4) | 15]
			}).flat(),
			...(tokens < 8 ? closing : []),
		]
	})
	const content = Uint8Array.from([
		...groups.flat(),
		...(references % 8 === 0 ? [1, ...closing] : []),
	])
	return frameCompressedRTF(content, written)
}

/**
 * Maps each volume mode the class 24 records cite to the builder of its input at `count` units, a
 * candidate for a collection, string, or array that reaches a fixed host limit.
 *
 * @remarks
 * - `eml-names` — a header block of `count` distinct header names
 * - `eml-params` — one `Content-Type` header with `count` distinct parameter names
 * - `eml-sections` — one parameter with `count` RFC 2231 section indexes
 * - `eml-ids` — a `multipart/related` message of `count` parts, each with its own `Content-ID`
 * - `eml-lines` — a header block of `count` lines `a` with no colon
 * - `eml-word` — a subject of one Q encoded word of `count` bytes
 * - `eml-label` — a subject of one encoded word whose label holds `count` `*`
 * - `eml-words` — a subject of `count` one-byte encoded words
 * - `eml-parts` — a `multipart/mixed` message of `count` one-byte parts
 * - `eml-utf16` — a `text/plain; charset=utf-16le` body of `count` bytes `a`, each pair one U+6161
 * - `msg-string8` — a `.msg` whose `PT_STRING8` body stream holds `count` bytes
 * - `msg-unicode` — a `.msg` whose `PT_UNICODE` body stream holds `count` bytes
 * - `msg-rtf` — a `.msg` whose compressed RTF expands to `count` bytes, rounded up to 17
 * - `msg-fonts` — a `.msg` whose uncompressed RTF font table names `count` fonts
 * - `msg-groups` — a `.msg` whose uncompressed RTF holds `count` empty groups
 * - `msg-props` — a `.msg` whose root property stream holds `count` 16-byte records of zeros; at
 *   134,217,728 records it is the 2,147,483,680-byte stream the integer-width reading burns
 * - `msg-nameid` — a `.msg` whose named-property entry stream holds `count` 8-byte entries
 */
export const VOLUME_BUILDERS: Readonly<Record<string, (count: number) => MSGInput>> = Object.freeze(
	{
		'eml-names': (count: number) => ({
			bytes: encodeRepeated(
				'',
				count,
				(index) => `h${index.toString(36)}: v\r\n`,
				'Subject: Figures\r\n\r\nBody\r\n',
			),
			name: 'message.eml',
		}),
		'eml-params': (count: number) => ({
			bytes: encodeRepeated(
				'Subject: Figures\r\nContent-Type: text/plain',
				count,
				(index) => `; p${index.toString(36)}=v`,
				'\r\n\r\nBody\r\n',
			),
			name: 'message.eml',
		}),
		'eml-sections': (count: number) => ({
			bytes: encodeRepeated(
				'Subject: Figures\r\nContent-Type: text/plain',
				count,
				(index) => `; p*${index}=v`,
				'\r\n\r\nBody\r\n',
			),
			name: 'message.eml',
		}),
		'eml-ids': (count: number) => ({
			bytes: encodeRepeated(
				'Subject: Figures\r\nContent-Type: multipart/related; boundary=b\r\n\r\n--b\r\nContent-Type: text/html\r\n\r\n<p>Hi</p>\r\n',
				count,
				(index) =>
					`--b\r\nContent-Type: image/png\r\nContent-ID: <${index.toString(36)}>\r\n\r\nx\r\n`,
				'--b--\r\n',
			),
			name: 'message.eml',
		}),
		'eml-lines': (count: number) => ({
			bytes: encodeRepeated('Subject: Figures\n', count, () => 'a\n', '\nBody\n'),
			name: 'message.eml',
		}),
		'eml-word': (count: number) => ({
			bytes: encodeRepeated('Subject: =?utf-8?Q?', count, () => 'a', '?=\r\n\r\nBody\r\n'),
			name: 'message.eml',
		}),
		'eml-label': (count: number) => ({
			bytes: encodeRepeated('Subject: =?', count, () => 'a*', '?Q?a?=\r\n\r\nBody\r\n'),
			name: 'message.eml',
		}),
		'eml-words': (count: number) => ({
			bytes: encodeRepeated('Subject: ', count, () => '=?a?Q?a?=', '\r\n\r\nBody\r\n'),
			name: 'message.eml',
		}),
		'eml-parts': (count: number) => ({
			bytes: encodeRepeated(
				'Subject: Figures\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n',
				count,
				() => '--b\r\n\r\nz\r\n',
				'--b--\r\n',
			),
			name: 'message.eml',
		}),
		'eml-utf16': (count: number) => {
			const head = asciiBytes('Content-Type: text/plain; charset=utf-16le\r\n\r\n')
			const bytes = new Uint8Array(head.length + count).fill(0x61)
			bytes.set(head, 0)
			return { bytes, name: 'message.eml' }
		},
		'msg-string8': (count: number) =>
			buildStreamMessage('__substg1.0_1000001E', new Uint8Array(count).fill(0x61)),
		'msg-unicode': (count: number) =>
			buildStreamMessage(
				'__substg1.0_1000001F',
				Uint8Array.from({ length: count }, (_, index) => (index % 2 === 0 ? 0x61 : 0)),
			),
		'msg-rtf': (count: number) =>
			buildStreamMessage('__substg1.0_10090102', buildExpandingRTF(count)),
		'msg-fonts': (count: number) => {
			const text = encodeRepeated(
				'{\\rtf1\\ansi\\fromhtml1{\\fonttbl',
				count,
				(index) => `{\\f${index}\\fcharset0 a;}`,
				'}{\\*\\htmltag <p>}}',
			)
			return buildStreamMessage(
				'__substg1.0_10090102',
				frameCompressedRTF(text, text.length, RTF_UNCOMPRESSED_MAGIC),
			)
		},
		'msg-groups': (count: number) => {
			const text = encodeRepeated(
				'{\\rtf1\\ansi\\fromhtml1',
				count,
				() => '{}',
				'{\\*\\htmltag <p>}}',
			)
			return buildStreamMessage(
				'__substg1.0_10090102',
				frameCompressedRTF(text, text.length, RTF_UNCOMPRESSED_MAGIC),
			)
		},
		'msg-props': (count: number) => {
			const stream = new Uint8Array(32 + count * 16)
			return burnCFB([
				{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, length: 0, children: [1] },
				{
					name: '__properties_version1.0',
					category: MSG_CATEGORY_DOCUMENT,
					length: stream.length,
					provider: () => stream,
				},
			])
		},
		'msg-nameid': (count: number) => {
			const stream = new Uint8Array(count * 8)
			return burnCFB([
				{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, length: 0, children: [1, 2] },
				{
					name: '__properties_version1.0',
					category: MSG_CATEGORY_DOCUMENT,
					length: 32,
					provider: () => new Uint8Array(32),
				},
				{
					name: '__nameid_version1.0',
					category: MSG_CATEGORY_DIRECTORY,
					length: 0,
					children: [3, 4],
				},
				{
					name: '__substg1.0_00020102',
					category: MSG_CATEGORY_DOCUMENT,
					length: 0,
					provider: () => new Uint8Array(0),
				},
				{
					name: '__substg1.0_00030102',
					category: MSG_CATEGORY_DOCUMENT,
					length: stream.length,
					provider: () => stream,
				},
			])
		},
	},
)

/**
 * Builds the `msg-reached` directory: a `.msg` whose root storage holds `count` empty streams named
 * by their index in base 36, so the directory tree reaches `count + 1` entries.
 */
export function buildReachedFile(count: number): Uint8Array {
	return burnCFB([
		{
			name: 'Root Entry',
			category: MSG_CATEGORY_ROOT,
			length: 0,
			children: Array.from({ length: count }, (_, index) => index + 1),
		},
		...Array.from({ length: count }, (_, index) => ({
			name: index.toString(36),
			category: MSG_CATEGORY_DOCUMENT,
			length: 0,
		})),
	])
}

/**
 * Builds the property-pair stream file: a `.msg` whose root property stream repeats
 * `PidTagMessageFlags` (0x0E070003) in `count` 16-byte records after its 32-byte header, record `i`
 * holding the value `i`.
 */
export function buildPairsFile(count: number): Uint8Array {
	const stream = new Uint8Array(32 + count * 16)
	const view = new DataView(stream.buffer)
	for (let index = 0; index < count; index++) {
		view.setUint32(32 + index * 16, 0x0e070003, true)
		view.setUint32(32 + index * 16 + 4, 0x06, true)
		view.setUint32(32 + index * 16 + 8, index, true)
	}
	return burnCFB([
		{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, length: 0, children: [1] },
		{
			name: '__properties_version1.0',
			category: MSG_CATEGORY_DOCUMENT,
			length: stream.length,
			provider: () => stream,
		},
	])
}

/** Lists the control words the RTF differential draws: font, codepage, Unicode, HTML-tag, and escape forms. */
export const RTF_DRAW_WORDS: readonly string[] = Object.freeze([
	'\\fromhtml1 ',
	'\\fromtext ',
	'\\htmlrtf ',
	'\\htmlrtf0 ',
	'\\htmlrtf1 ',
	'\\f0 ',
	'\\f1',
	'\\f2 ',
	'\\deff1 ',
	'\\fcharset204 ',
	'\\fcharset0 ',
	'\\fcharset128 ',
	'\\fonttbl',
	'\\colortbl ',
	'\\*',
	'\\htmltag ',
	'\\htmltag64 ',
	'\\u8364 ',
	'\\u-3913?',
	'\\uc0 ',
	'\\uc2 ',
	'\\uc-1 ',
	'\\par ',
	'\\par\n',
	'\\tab ',
	'\\line ',
	'\\ansicpg1251 ',
	'\\ansicpg932 ',
	'\\pict ',
	'\\b ',
	'\\\n',
	'\\~',
	'\\{',
	'\\}',
	'\\\\',
])

/** Lists the literal runs the RTF differential draws, single-byte and double-byte codepage bytes among them. */
export const RTF_DRAW_LITERALS: readonly string[] = Object.freeze([
	'a',
	'b',
	' ',
	'\r\n',
	'\n',
	';',
	'<p>',
	'\x82',
	'\xe9',
	'\xcf',
	'\x81\x40',
])

function drawRTFToken(random: () => number): string {
	const roll = random()
	if (roll < 0.16) return '{'
	if (roll < 0.3) return '}'
	if (roll < 0.62) return pickCensusItem(random, RTF_DRAW_WORDS)
	if (roll < 0.72) {
		const hex = '0123456789abcdefABCDEFg'
		return `\\'${hex[Math.floor(random() * hex.length)] ?? ''}${hex[Math.floor(random() * hex.length)] ?? ''}`
	}
	if (roll < 0.73) return '\\'
	if (roll < 0.735) return '{'.repeat(1020 + Math.floor(random() * 8))
	return pickCensusItem(random, RTF_DRAW_LITERALS)
}

/**
 * Draws the RTF document of one seed for the RTF differential: an encapsulating head most of the
 * time, up to 120 tokens over `{`, `}`, `\`, {@link RTF_DRAW_WORDS}, `\'hh` escapes, runs of about
 * 1024 `{`, and {@link RTF_DRAW_LITERALS}, then up to three `}`, one byte per character.
 */
export function drawRTFDocument(seed: number): Uint8Array {
	const random = seededRandom(seed)
	const head = random() < 0.85 ? '{\\rtf1\\ansi\\fromhtml1 ' : random() < 0.5 ? '{\\rtf1' : ''
	const tokens = Array.from({ length: Math.floor(random() * 120) }, () => drawRTFToken(random))
	const tail = random() < 0.6 ? '}'.repeat(Math.floor(random() * 4)) : ''
	const text = `${head}${tokens.join('')}${tail}`
	return Uint8Array.from({ length: text.length }, (_, index) => text.charCodeAt(index) & 0xff)
}

// === Bounds

/**
 * Builds an `.eml` whose header block, every byte before the blank line, holds exactly `length`
 * bytes: one `Subject` header padded with `a`, then the body `Body`. `length` must be 11 or more.
 */
export function buildHeaderBlockEML(length: number): Uint8Array {
	return new TextEncoder().encode(`Subject: ${'a'.repeat(length - 11)}\r\n\r\nBody`)
}

/**
 * Builds an RTF document of exactly `length` bytes that encapsulates the HTML `<p>`: a
 * `\fromhtml1` head and one HTML tag, padded with line feeds before the closing brace. `length` must
 * be 34 or more.
 */
export function buildRTFDocument(length: number): Uint8Array {
	const head = '{\\rtf1\\fromhtml1 {\\*\\htmltag <p>}'
	return new TextEncoder().encode(`${head}${'\n'.repeat(length - head.length - 1)}}`)
}

// === Scale

function buildScaleMessage(subject: string): MessageFixture {
	return {
		properties: [[PROPERTY_TAGS.messageCodepage, encodeFixedValue(1252)]],
		streams: [
			[PROPERTY_TAGS.subject, encodeUnicodeValue(subject)],
			[PROPERTY_TAGS.body, encodeUnicodeValue(`Body of ${subject}`)],
		],
	}
}

function buildScaleRTF(text: string): readonly CompoundNode[] {
	const body = new TextEncoder().encode(text)
	return buildMessageNodes(
		{
			...buildScaleMessage('Root'),
			nodes: [
				{
					name: '__substg1.0_10090102',
					bytes: frameCompressedRTF(body, body.length, RTF_UNCOMPRESSED_MAGIC),
				},
			],
		},
		32,
	)
}

/**
 * Maps each `.msg` cost family to the builder of its file at `count` units.
 *
 * @remarks
 * - `attachments` — `count` data attachments of 64 bytes
 * - `embedded` — `count` attachments that each embed a message
 * - `recipients` — `count` recipients
 * - `streams` — `count` Unicode value streams on the root
 * - `named` — `count` string-named properties in `__nameid_version1.0`, with a value stream for
 *   each of the first 2000
 * - `wide` — a storage of `count` streams beside `count` storages of one stream each
 * - `bigstream` — one binary stream of `count` × 4096 bytes
 * - `ministreams` — `count` binary streams of 48 bytes in the mini stream
 * - `rtf` — an uncompressed RTF body of `count` HTML-tag paragraphs
 * - `rtfLongWord` — an uncompressed RTF body with one control word of `count` × 8 letters
 * - `rtfGroups` — an uncompressed RTF body of up to 1000 nested groups and `count` HTML tags
 */
export const SCALE_MSG_FAMILIES: Readonly<Record<string, (count: number) => Uint8Array>> =
	Object.freeze({
		attachments: (count: number) =>
			buildMessageFile({
				...buildScaleMessage('Root'),
				attachments: Array.from({ length: count }, (_, index) => ({
					properties: [[PROPERTY_TAGS.attachMethod, encodeFixedValue(1)]],
					streams: [
						[PROPERTY_TAGS.attachData, new Uint8Array(64).fill(index & 0xff)],
						[PROPERTY_TAGS.fileName, encodeUnicodeValue(`figures-${index}.bin`)],
					],
				})),
			}),
		embedded: (count: number) =>
			buildMessageFile({
				...buildScaleMessage('Root'),
				attachments: Array.from({ length: count }, (_, index) =>
					embedMessage(buildScaleMessage(`Embedded ${index}`)),
				),
			}),
		recipients: (count: number) =>
			buildMessageFile({
				...buildScaleMessage('Root'),
				recipients: Array.from({ length: count }, (_, index) => ({
					properties: [[PROPERTY_TAGS.recipientType, encodeFixedValue(1)]],
					streams: [
						[PROPERTY_TAGS.displayName, encodeUnicodeValue(`Reader ${index}`)],
						[PROPERTY_TAGS.smtpAddress, encodeUnicodeValue(`reader${index}@example.com`)],
					],
				})),
			}),
		streams: (count: number) => {
			const message = buildScaleMessage('Root')
			return buildMessageFile({
				...message,
				streams: [
					...(message.streams ?? []),
					...Array.from(
						{ length: count },
						(_, index) =>
							[(0x8000 + index) * 0x10000 + 0x001f, encodeUnicodeValue(`value ${index}`)] as const,
					),
				],
			})
		},
		named: (count: number) => {
			const message = buildScaleMessage('Root')
			return buildMessageFile({
				...message,
				streams: [
					...(message.streams ?? []),
					...Array.from(
						{ length: Math.min(count, 2000) },
						(_, index) =>
							[(0x8000 + index) * 0x10000 + 0x001f, encodeUnicodeValue(`named ${index}`)] as const,
					),
				],
				nodes: [
					buildNameStorage(
						Array.from({ length: count }, (_, index) => ({
							set: PSETID_APPOINTMENT,
							name: `PropertyName${index}`,
						})),
					),
				],
			})
		},
		wide: (count: number) =>
			buildCompoundFile([
				...buildMessageNodes(buildScaleMessage('Root'), 32),
				{
					name: 'F0',
					children: Array.from({ length: count }, (_, index) => ({ name: `D${index}` })),
				},
				...Array.from({ length: count }, (_, index) => ({
					name: `F${index + 1}`,
					children: [{ name: 'D' }],
				})),
			]),
		bigstream: (count: number) =>
			buildCompoundFile([
				...buildMessageNodes(buildScaleMessage('Root'), 32),
				{ name: '__substg1.0_10130102', bytes: new Uint8Array(4096 * count).fill(0x3c) },
			]),
		ministreams: (count: number) =>
			buildCompoundFile([
				...buildMessageNodes(buildScaleMessage('Root'), 32),
				...Array.from({ length: count }, (_, index) => ({
					name: `__substg1.0_${(0x8000 + index).toString(16).toUpperCase()}0102`,
					bytes: new Uint8Array(48).fill(index & 0xff),
				})),
			]),
		rtf: (count: number) =>
			buildCompoundFile(
				buildScaleRTF(
					`{\\rtf1\\ansi\\fromhtml1 ${'{\\*\\htmltag64 <p>}cell\\par '.repeat(count)}}`,
				),
			),
		rtfLongWord: (count: number) =>
			buildCompoundFile(
				buildScaleRTF(
					`{\\rtf1\\ansi\\fromhtml1 {\\*\\htmltag64 <p>}\\${'a'.repeat(count * 8)} text\\par }`,
				),
			),
		rtfGroups: (count: number) => {
			const depth = Math.min(count, 1000)
			return buildCompoundFile(
				buildScaleRTF(
					`{\\rtf1\\ansi\\fromhtml1 ${'{\\*\\htmltag64 <b>}{'.repeat(depth)}x${'}'.repeat(depth)}${'{\\*\\htmltag64 <i>}'.repeat(count)}}`,
				),
			)
		},
	})

function collectSiblingTree(
	view: DataView,
	offsets: readonly number[],
	root: number,
): readonly number[] {
	const members: number[] = []
	const seen = new Uint8Array(offsets.length)
	const stack = [root]
	while (stack.length > 0) {
		const index = stack.pop() ?? -1
		const offset = offsets[index]
		if (offset === undefined || seen[index] === 1) continue
		seen[index] = 1
		members.push(index)
		stack.push(
			view.getUint32(offset + MSG_PROP_PREVIOUS_PROPERTY_OFFSET, true),
			view.getUint32(offset + MSG_PROP_NEXT_PROPERTY_OFFSET, true),
		)
	}
	return members
}

// rewrites the sibling tree under the record at `parent` into one list in name order, linked
// through `next` for the right side and through `previous`, from the last name, for the left side
function listSiblingTree(
	bytes: Uint8Array,
	offsets: readonly number[],
	parent: number,
	side: 'left' | 'right',
): void {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	const owner = offsets[parent]
	if (owner === undefined) return
	const sorted = collectSiblingTree(
		view,
		offsets,
		view.getUint32(owner + MSG_PROP_CHILD_PROPERTY_OFFSET, true),
	).toSorted((left, right) =>
		compareCFBName(
			readRecordName(bytes, offsets[left] ?? 0),
			readRecordName(bytes, offsets[right] ?? 0),
		),
	)
	const members = side === 'left' ? sorted.toReversed() : sorted
	const head = members[0]
	if (head === undefined) return
	view.setUint32(owner + MSG_PROP_CHILD_PROPERTY_OFFSET, head, true)
	for (const [position, index] of members.entries()) {
		const offset = offsets[index] ?? 0
		const following = members[position + 1] ?? 0xffffffff
		view.setUint32(
			offset + MSG_PROP_PREVIOUS_PROPERTY_OFFSET,
			side === 'left' ? following : 0xffffffff,
			true,
		)
		view.setUint32(
			offset + MSG_PROP_NEXT_PROPERTY_OFFSET,
			side === 'right' ? following : 0xffffffff,
			true,
		)
		// the color byte follows the category byte; a list holds black nodes alone
		bytes[offset + MSG_PROP_CATEGORY_OFFSET + 1] = 1
	}
}

/**
 * Maps each pointer rule of the cost census to the patch that returns a copy of a compound file
 * with its directory pointers rewritten.
 *
 * @remarks
 * - `none` — the file as built
 * - `rightList` — the root's children in one list through `next`, in name order
 * - `leftList` — the root's children in one list through `previous`, from the last name
 * - `shareChild` — every storage names the first storage's child
 * - `innerLists` — each storage's children in one list through `next`
 */
export const SCALE_PATCHES: Readonly<Record<string, (bytes: Uint8Array) => Uint8Array>> =
	Object.freeze({
		none: (bytes: Uint8Array) => bytes,
		rightList: (bytes: Uint8Array) => {
			const copy = new Uint8Array(bytes)
			listSiblingTree(copy, collectDirectoryOffsets(copy), 0, 'right')
			return copy
		},
		leftList: (bytes: Uint8Array) => {
			const copy = new Uint8Array(bytes)
			listSiblingTree(copy, collectDirectoryOffsets(copy), 0, 'left')
			return copy
		},
		shareChild: (bytes: Uint8Array) => {
			const copy = new Uint8Array(bytes)
			const view = new DataView(copy.buffer)
			const storages = collectDirectoryOffsets(copy).filter(
				(offset) =>
					copy[offset + MSG_PROP_CATEGORY_OFFSET] === MSG_CATEGORY_DIRECTORY &&
					view.getUint32(offset + MSG_PROP_CHILD_PROPERTY_OFFSET, true) !== 0xffffffff,
			)
			const first = storages[0]
			if (first === undefined) return copy
			const shared = view.getUint32(first + MSG_PROP_CHILD_PROPERTY_OFFSET, true)
			for (const offset of storages)
				view.setUint32(offset + MSG_PROP_CHILD_PROPERTY_OFFSET, shared, true)
			return copy
		},
		innerLists: (bytes: Uint8Array) => {
			const copy = new Uint8Array(bytes)
			const offsets = collectDirectoryOffsets(copy)
			for (const [index, offset] of offsets.entries()) {
				if (copy[offset + MSG_PROP_CATEGORY_OFFSET] === MSG_CATEGORY_DIRECTORY) {
					listSiblingTree(copy, offsets, index, 'right')
				}
			}
			return copy
		},
	})

/**
 * Returns the base count of a `.msg` cost family under a pointer rule, whose 4 times is the step
 * the bench reads: 32 for `bigstream`, 1000 for `rtf`, 4096 under a list rule, and 512 otherwise.
 */
export function readScaleBase(family: string, patch: string): number {
	if (family === 'bigstream') return 32
	if (family === 'rtf') return 1000
	return patch === 'rightList' || patch === 'leftList' || patch === 'innerLists' ? 4096 : 512
}

/**
 * Builds the line-feed boundary `.eml` at `count` units: a `boundary*` parameter of `count`
 * percent-encoded line-feed and `--` runs, over a body of `count` `--` lines.
 */
export function buildLineFeedBoundaryEML(count: number): Uint8Array {
	return asciiBytes(
		`Content-Type: multipart/mixed; boundary*=utf-8''${'%0A--'.repeat(count)}Z\r\n\r\n${'--\n'.repeat(count)}`,
	)
}

/**
 * Drives every public call {@link collectCensusOutcomes} drives on one intact input in its plain
 * form, and returns a description of each throw that is not an `MSGError`.
 */
export function driveEveryCall(input: MSGInput, format: CensusFormat): readonly string[] {
	const bytes =
		input instanceof Uint8Array ? input : input instanceof ArrayBuffer ? undefined : input.bytes
	const outcomes = collectCensusOutcomes({
		seed: 0,
		source: 'scale',
		format,
		mutation: '',
		form: 'plain',
		bytes: bytes ?? new Uint8Array(0),
		input,
		depth: 0,
	})
	return outcomes.flatMap((outcome) =>
		outcome.verdict === 'thrown' ? [`${outcome.call}: ${outcome.detail}`] : [],
	)
}
