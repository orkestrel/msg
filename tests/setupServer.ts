import type { MatrixCase, MatrixSubject } from '@orkestrel/test'
import type { MSGBurnerEntry } from '@src/core'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isSuccess } from '@orkestrel/contract'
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
	MSG_MINI_STREAM_CUTOFF,
	MSG_PROP_CHILD_PROPERTY_OFFSET,
	MSG_PROP_NAME_SIZE_OFFSET,
	MSG_PROP_NEXT_PROPERTY_OFFSET,
	MSG_PROP_SIZE_OFFSET,
	MSG_PROP_START_BLOCK_OFFSET,
	MSG_S_BIG_BLOCK_MARK,
	MSG_SECTOR_SIZE,
	RTF_COMPRESSED_MAGIC,
	RTF_DICTIONARY,
	RTF_MAX_DEPTH,
	RTF_UNCOMPRESSED_MAGIC,
	burnCFB,
	createMSG,
	extractRTFHTML,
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
