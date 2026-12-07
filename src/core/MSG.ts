/**
 * Parses .eml (RFC 2822 / MIME) and .msg (Outlook CFB/OLE2 compound
 * binary) files into a structured email chain, and — for .msg input —
 * exposes the raw MAPI field tree plus attachment/burn access. Parsing
 * is eager: the constructor either fully parses the input or throws a
 * typed {@link MSGError}. A byte-level MIME parser handles .eml, and native
 * DataView operations handle the CFB format. Runtime type tests come from
 * `@orkestrel/contract`.
 */

import type {
	MSGInterface,
	MSGInput,
	EmailInput,
	EmailMessage,
	MSGOptions,
	EmailChain,
	MSGFieldData,
	MSGAttachment,
	MSGRecipientRole,
	MSGDirectoryEntry,
	MSGFieldAccumulator,
	MSGNameIdEntry,
	MSGBurnerEntry,
} from './types.js'
import {
	attempt,
	isArrayBuffer,
	isBoolean,
	isFiniteNumber,
	isNumber,
	isString,
	isUint8Array,
} from '@orkestrel/contract'
import { MSGError } from './errors.js'
import {
	MSG_END_OF_CHAIN,
	MSG_FILE_HEADER,
	MSG_UNUSED_BLOCK,
	MSG_SECTOR_SIZE,
	MSG_L_BIG_BLOCK_SIZE,
	MSG_L_BIG_BLOCK_MARK,
	MSG_MINI_SECTOR_SIZE,
	MSG_MINI_STREAM_CUTOFF,
	MSG_PROPERTY_FLAGS,
	MSG_TAG_MESSAGE_CODEPAGE,
	MSG_HEADER_PROPERTY_START_OFFSET,
	MSG_HEADER_BAT_START_OFFSET,
	MSG_HEADER_BAT_COUNT_OFFSET,
	MSG_HEADER_SBAT_START_OFFSET,
	MSG_HEADER_SBAT_COUNT_OFFSET,
	MSG_HEADER_XBAT_START_OFFSET,
	MSG_HEADER_XBAT_COUNT_OFFSET,
	MSG_PROP_NO_INDEX,
	MSG_DIRECTORY_ENTRY_SIZE,
	MSG_PROP_NAME_SIZE_OFFSET,
	MSG_PROP_CATEGORY_OFFSET,
	MSG_PROP_PREVIOUS_PROPERTY_OFFSET,
	MSG_PROP_NEXT_PROPERTY_OFFSET,
	MSG_PROP_CHILD_PROPERTY_OFFSET,
	MSG_PROP_START_BLOCK_OFFSET,
	MSG_PROP_SIZE_OFFSET,
	MSG_CATEGORY_DIRECTORY,
	MSG_CATEGORY_DOCUMENT,
	MSG_CATEGORY_ROOT,
	MSG_PREFIX_ATTACHMENT,
	MSG_PREFIX_RECIPIENT,
	MSG_PREFIX_DOCUMENT,
	MSG_PREFIX_NAMEID,
	MSG_FIELD_NAMES,
	MSG_FIELD_FULL_NAMES,
	MSG_FIELD_TYPES,
	MSG_FIELD_CLASS_ATTACHMENT_DATA,
	MSG_FIELD_DIR_TYPE_INNER_MSG,
	MSG_PIDLIDS,
	MSG_MAPI_RECIPIENT_TO,
	MSG_MAPI_RECIPIENT_CC,
	MSG_MAPI_RECIPIENT_BCC,
	MSG_BURNER_NAME_MAX,
	MSG_MAX_HIERARCHY_DEPTH,
	MSG_MAX_BURN_FACTOR,
	FALLBACK_ATTACHMENT_NAME,
	FALLBACK_CHARSET,
	HOST_MAX_STRING_LENGTH,
} from './constants.js'
import {
	collectMessages,
	detectFormat,
	matchesEML,
	matchesMSG,
	truncateAtNull,
	readUTF16String,
	decodeText,
	supportsEncoding,
	fileTimeToUTCString,
	toHexLower,
	readMicrosoftUUID,
	resolveCodepage,
	compareCFBName,
	computePaddedLength,
} from './helpers.js'
import { parseMIMEPart } from './parsers.js'
import { burnCFB, extractMessageFromMSG } from './shapers.js'

// === MSG

/**
 * Parses raw `.eml` or `.msg` file bytes into a structured {@link EmailChain}, exposing — for
 * `.msg` input — the raw MAPI field tree, attachment binary access, and CFB reconstitution.
 *
 * @remarks
 * Every parsing step treats the input as untrusted: sector and property chains are cycle-guarded
 * and length-capped, every raw byte range is bounds-checked before a view is constructed over it,
 * and every failure surfaces as a typed {@link MSGError} rather than a raw `RangeError` or
 * `TypeError`.
 *
 * @example
 * ```ts
 * import { MSG } from '@src/core'
 *
 * const msg = new MSG({ bytes, name: 'message.eml' })
 * console.log(msg.chain.format)
 * console.log(msg.chain.messages[0].text)
 * ```
 */
export class MSG implements MSGInterface {
	readonly #options: MSGOptions
	readonly #chain: EmailChain
	readonly #view: DataView
	readonly #byteLength: number
	readonly #totalSectors: number
	#bigBlockSize = 0
	#bigBlockLength = 0
	#xBlockLength = 0
	#batCount = 0
	#propertyStart = 0
	#sbatStart = 0
	#sbatCount = 0
	#xbatStart = 0
	#xbatCount = 0
	#bat: number[] = []
	#sbat: number[] = []
	#properties: MSGDirectoryEntry[] = []
	#claims = new Int32Array(0)
	#miniClaims = new Int32Array(0)
	#bigBlockTable: number[] = []
	#fields: MSGFieldData | undefined
	#named: ReadonlyMap<number, MSGNameIdEntry> = new Map()
	#nameStorages: readonly MSGDirectoryEntry[] = []

	/**
	 * Creates and eagerly parses an MSG/EML instance.
	 *
	 * @param input - Raw MSG bytes, or an {@link EmailInput} for EML/MSG parsing
	 * @param options - Parser configuration
	 * @throws {@link MSGError} with code `UNSUPPORTED` when `options.encoding` names a label the
	 * host's `TextDecoder` refuses, with code `UNSUPPORTED`, `MALFORMED`, `CYCLE`, or `RANGE`
	 * when the input cannot be parsed, and with code `RANGE` when the burn volume of its embedded
	 * messages and storages, which counts each stream's length and one directory record per entry
	 * of every standalone burn, passes {@link MSG_MAX_BURN_FACTOR} times the input's byte length,
	 * or when the input's buffer is detached or resized below the input's span
	 */
	constructor(input: MSGInput, options?: MSGOptions) {
		const buffer = isArrayBuffer(input)
			? input
			: isUint8Array(input)
				? input.buffer
				: input.bytes.buffer
		// a zero-length view over any live buffer constructs; only a detached buffer refuses it
		if (!attempt(() => new DataView(buffer, 0, 0)).success) {
			throw new MSGError('RANGE', 'the input buffer is detached; pass bytes whose buffer is intact')
		}
		if (!isArrayBuffer(input)) {
			const view = isUint8Array(input) ? input : input.bytes
			// `at` validates its receiver, so it throws for every view a resized buffer leaves out of bounds
			if (!attempt(() => view.at(0)).success) {
				throw new MSGError(
					'RANGE',
					'the input view lies outside its resized buffer; pass a view whose buffer still holds its bytes',
				)
			}
		}
		const encoding = options?.encoding
		if (encoding !== undefined && !supportsEncoding(encoding)) {
			throw new MSGError(
				'UNSUPPORTED',
				`encoding ${JSON.stringify(encoding)} — the host decodes no text under that label; pass a WHATWG Encoding Standard label such as "windows-1252"`,
				{ encoding },
			)
		}
		this.#options = { ...(options ?? {}) }

		const raw = isUint8Array(input) || isArrayBuffer(input)
		const inputData: EmailInput = isUint8Array(input)
			? { bytes: input }
			: isArrayBuffer(input)
				? { bytes: new Uint8Array(input) }
				: input
		const bytes = inputData.bytes
		const name = inputData.name
		const mime = inputData.mime
		const sniffFormat = !raw

		this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
		this.#byteLength = bytes.byteLength
		this.#totalSectors = Math.ceil(this.#byteLength / MSG_SECTOR_SIZE)

		const format = sniffFormat
			? (detectFormat(name, mime) ??
				(matchesMSG(bytes) ? 'msg' : matchesEML(bytes) ? 'eml' : undefined))
			: 'msg'

		if (format === undefined) {
			throw new MSGError(
				'UNSUPPORTED',
				`"${name ?? 'input'}" — only .eml and .msg files are supported`,
				{
					name,
					mime,
				},
			)
		}

		if (format === 'msg') {
			this.#parseHeader()
			this.#bat = this.#readBat()
			if (this.#xbatCount > 0) {
				this.#readXbat()
			}
			this.#sbat = this.#readSbat()
			this.#properties = this.#readProperties(this.#propertyStart)
			this.#claimSectors()
			this.#bigBlockTable = this.#buildBigBlockTable()
			// found once, because each embedded burn copies them and a scan per burn is quadratic
			this.#nameStorages = (this.#properties[0]?.children ?? []).flatMap((index) => {
				const child = this.#properties[index]
				return child?.category === MSG_CATEGORY_DIRECTORY && child.name === MSG_PREFIX_NAMEID
					? [child]
					: []
			})
			this.#named = this.#readNamedProperties()

			const fields = this.#extractFields()
			const root = this.#properties[0]
			// each embedded burn adds what a folder with no members of its own gains, less its root record
			const named =
				root === undefined
					? 0
					: this.#measureFolder({ ...root, children: [] }, true, undefined) -
						MSG_DIRECTORY_ENTRY_SIZE
			const volume = this.#measureBurns(fields, fields.messageCodepage, named)
			const max = MSG_MAX_BURN_FACTOR * this.#byteLength
			if (volume > max) {
				throw new MSGError(
					'RANGE',
					`the standalone burns of the embedded messages and storages would write ${volume} bytes, past MSG_MAX_BURN_FACTOR (${MSG_MAX_BURN_FACTOR}) times the ${this.#byteLength}-byte input`,
					{ bytes: volume, max },
				)
			}
			this.#fields = fields
			this.#chain = {
				format: 'msg',
				messages: this.#collectMessages(fields, fields.messageCodepage),
			}
		} else {
			this.#chain = { format: 'eml', messages: collectMessages(parseMIMEPart(bytes)) }
		}
	}

	/**
	 * Returns the current parser configuration.
	 *
	 * @returns A copy of the configured {@link MSGOptions} — the internal
	 * reference is never leaked
	 */
	get options(): MSGOptions {
		return { ...this.#options }
	}

	/**
	 * Holds the parsed email chain. The detected format is available through
	 * `chain.format`.
	 */
	get chain(): EmailChain {
		return this.#chain
	}

	/**
	 * Holds parsed MSG field data, or `undefined` when the parsed format is
	 * `'eml'`.
	 */
	get fields(): MSGFieldData | undefined {
		return this.#fields
	}

	/**
	 * Reads attachment binary content by index.
	 *
	 * Requires `'msg'` input. For `'eml'` input the MAPI field tree this index
	 * addresses is absent, so every index throws; read an `.eml` file's
	 * attachments from `chain.messages[0].attachments` instead.
	 *
	 * @param index - Zero-based index into the parsed attachment list
	 * @returns File name and raw binary content
	 * @throws {@link MSGError} with code `RANGE` when the index is out of bounds,
	 * for every index when the parsed format is `'eml'`, when the input's buffer is
	 * detached or resized below the span the instance was built over, and when an embedded
	 * message's name, its subject or display name with `.msg` appended, would pass
	 * {@link HOST_MAX_STRING_LENGTH} code units, and with code `MALFORMED`
	 * when the input's bytes changed after construction so that a chain names a sector the file
	 * does not hold
	 */
	attachment(index: number): MSGAttachment {
		this.#assertIntact()
		return this.#readAttachment(
			this.#fields?.attachments ?? [],
			index,
			this.#fields?.messageCodepage,
		)
	}

	/**
	 * Rebuilds the parsed MSG as a standalone CFB/.msg binary.
	 *
	 * @returns Complete CFB byte stream
	 * @throws {@link MSGError} with code `BURN` when the parsed structure
	 * cannot be reconstituted, with code `RANGE` when the input's buffer is detached or
	 * resized below the span the instance was built over, and with code `MALFORMED` when the
	 * input's bytes changed after construction so that a chain names a sector the file does not
	 * hold
	 */
	burn(): Uint8Array {
		if (this.#chain.format !== 'msg' || this.#fields === undefined) {
			throw new MSGError('BURN', 'Unable to burn a non-message field data structure', {
				format: this.#chain.format,
			})
		}

		const root = this.#properties[0]
		if (root === undefined) {
			throw new MSGError('BURN', 'Unable to burn MSG file without a root entry')
		}

		this.#assertIntact()
		return this.#burnFolder(root, false, undefined)
	}

	// `attachment` and `burn` read the input's stream bytes when called; the fixed-length #view throws
	// on `byteLength` once its buffer is detached or shrunk below the span
	#assertIntact(): void {
		if (!attempt(() => this.#view.byteLength).success) {
			throw new MSGError(
				'RANGE',
				`the input buffer no longer holds the ${this.#byteLength} bytes the instance was built over; keep the buffer intact while the instance is read`,
				{ bytes: this.#byteLength },
			)
		}
	}

	// === Messages

	// nesting stops where the directory walk's depth bound stopped the field tree; `codepage` is
	// the PidTagMessageCodepage `fields` carries or inherits, as #readStorage resolves its label
	#collectMessages(fields: MSGFieldData, codepage: number | undefined): readonly EmailMessage[] {
		const message = extractMessageFromMSG({
			parse: () => fields,
			attachment: (index: number) =>
				this.#readAttachment(fields.attachments ?? [], index, codepage),
		})
		return [
			message,
			...(fields.attachments ?? []).flatMap((attachment) =>
				attachment.nested === undefined
					? []
					: this.#collectMessages(
							attachment.nested,
							attachment.nested.messageCodepage ?? attachment.messageCodepage ?? codepage,
						),
			),
		]
	}

	// the bytes the burns #collectMessages performs write; `named` is the copied named-property storage,
	// measured once, because walking it per embedded burn pays the embeddings × entries the bound refuses
	#measureBurns(fields: MSGFieldData, codepage: number | undefined, named: number): number {
		return (fields.attachments ?? []).reduce((total, attachment) => {
			const storage =
				attachment.folder === undefined ? undefined : this.#properties[attachment.folder]
			if (storage === undefined) return total
			// #readAttachment burns an embedded message carrying this codepage, as #readPaddedEntry pads
			const inherited =
				attachment.nested?.messageCodepage === undefined
					? (attachment.messageCodepage ?? codepage)
					: undefined
			const padded = (storage.children ?? []).reduce((sum, index) => {
				const child = this.#properties[index]
				return child?.category === MSG_CATEGORY_DOCUMENT && child.name === '__properties_version1.0'
					? sum + computePaddedLength(child.size, inherited) - child.size
					: sum
			}, 0)
			const copied = attachment.embedded === true ? named + padded : 0
			const nested =
				attachment.nested === undefined
					? 0
					: this.#measureBurns(
							attachment.nested,
							attachment.nested.messageCodepage ?? attachment.messageCodepage ?? codepage,
							named,
						)
			return total + this.#measureFolder(storage, false, undefined) + copied + nested
		}, 0)
	}

	// the bytes #burnFolder writes for `folder`: one directory record per entry, the root's included,
	// and each stream's length, read from #collectBurnerEntries without calling a provider
	#measureFolder(
		folder: MSGDirectoryEntry,
		embedded: boolean,
		codepage: number | undefined,
	): number {
		return this.#collectBurnerEntries(folder, 1, embedded, codepage).entries.reduce(
			(total, entry) => total + MSG_DIRECTORY_ENTRY_SIZE + entry.length,
			MSG_DIRECTORY_ENTRY_SIZE,
		)
	}

	#readAttachment(
		attachments: readonly MSGFieldData[],
		index: number,
		codepage: number | undefined,
	): MSGAttachment {
		const attachment = attachments[index]
		if (attachment === undefined) {
			throw new MSGError('RANGE', `Attachment index ${index} out of range`, { index })
		}
		const storage =
			attachment.folder === undefined ? undefined : this.#properties[attachment.folder]
		if (storage !== undefined && attachment.embedded === true) {
			const named = [attachment.fileName ?? '', attachment.fileNameShort ?? ''].find(
				(candidate) => candidate !== '',
			)
			// the subject, else the display name, gains `.msg` only when no file name names the attachment
			const stem =
				named === undefined
					? [attachment.nested?.subject ?? '', attachment.name ?? ''].find(
							(candidate) => candidate !== '',
						)
					: undefined
			const length = (stem?.length ?? 0) + 4
			if (stem !== undefined && length > HOST_MAX_STRING_LENGTH) {
				throw new MSGError(
					'RANGE',
					`Attachment ${index} name with .msg appended exceeds the longest string the host builds`,
					{ index, length, max: HOST_MAX_STRING_LENGTH },
				)
			}
			// a standalone file has no ancestor to inherit from, so it carries the inherited codepage itself
			const inherited =
				attachment.nested?.messageCodepage === undefined
					? (attachment.messageCodepage ?? codepage)
					: undefined
			return {
				name: named ?? (stem === undefined ? FALLBACK_ATTACHMENT_NAME : `${stem}.msg`),
				bytes: this.#burnFolder(storage, true, inherited),
			}
		}
		const entry = attachment.entry === undefined ? undefined : this.#properties[attachment.entry]
		const bytes =
			storage !== undefined
				? this.#burnFolder(storage, false, undefined)
				: entry === undefined
					? new Uint8Array(0)
					: this.#readEntry(entry)
		return {
			name: attachment.fileName ?? attachment.fileNameShort ?? attachment.name ?? 'unknown',
			bytes,
		}
	}

	// === Header Parsing

	#parseHeader(): void {
		if (
			this.#byteLength < MSG_FILE_HEADER.length ||
			!MSG_FILE_HEADER.every((byte, index) => this.#view.getUint8(index) === byte)
		) {
			throw new MSGError('UNSUPPORTED', 'Input is not a recognized CFB/MSG file')
		}
		if (this.#byteLength < MSG_SECTOR_SIZE) {
			throw new MSGError('MALFORMED', 'File is smaller than the minimum CFB header size', {
				byteLength: this.#byteLength,
			})
		}

		const v = this.#view
		const sectorMark = v.getUint8(30)
		this.#bigBlockSize =
			sectorMark === MSG_L_BIG_BLOCK_MARK ? MSG_L_BIG_BLOCK_SIZE : MSG_SECTOR_SIZE
		this.#bigBlockLength = this.#bigBlockSize / 4
		this.#xBlockLength = this.#bigBlockLength - 1

		const batCount = v.getInt32(MSG_HEADER_BAT_COUNT_OFFSET, true)
		const propertyStart = v.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true)
		const sbatStart = v.getInt32(MSG_HEADER_SBAT_START_OFFSET, true)
		const sbatCount = v.getInt32(MSG_HEADER_SBAT_COUNT_OFFSET, true)
		const xbatStart = v.getInt32(MSG_HEADER_XBAT_START_OFFSET, true)
		const xbatCount = v.getInt32(MSG_HEADER_XBAT_COUNT_OFFSET, true)

		this.#validateHeaderField('batCount', batCount)
		this.#validateHeaderField('sbatCount', sbatCount)
		this.#validateHeaderField('xbatCount', xbatCount)
		this.#validateHeaderField('propertyStart', propertyStart)

		this.#batCount = batCount
		this.#propertyStart = propertyStart
		this.#sbatStart = sbatStart
		this.#sbatCount = sbatCount
		this.#xbatStart = xbatStart
		this.#xbatCount = xbatCount
	}

	// two words: validates a single header count/sector field against totalSectors
	#validateHeaderField(name: string, value: number): void {
		if (value < 0 || value > this.#totalSectors) {
			throw new MSGError('MALFORMED', `CFB header field '${name}' is out of range`, {
				field: name,
				value,
			})
		}
	}

	// bounds guard shared by every raw byte-range read over the file view
	#assertBounds(start: number, length: number): void {
		if (start < 0 || length < 0 || start + length > this.#byteLength) {
			throw new MSGError('MALFORMED', 'Computed byte range exceeds file bounds', {
				start,
				length,
				byteLength: this.#byteLength,
			})
		}
	}

	// cycle guard shared by every sector-chain walk; each domain supplies its
	// own capacity (big-sector chains cap at totalSectors, the small-block
	// chain caps at the mini-FAT's own capacity) so a mini-stream chain -
	// which routinely has far more links than the file has big sectors - is
	// never conflated with a big-sector chain's cap
	#trackSector(
		visited: Set<number>,
		sector: number,
		label: string,
		limit: number,
		capacityLabel: string,
	): void {
		if (visited.has(sector)) {
			throw new MSGError('CYCLE', `${label} chain revisits sector ${sector}`, { sector })
		}
		if (visited.size >= limit) {
			throw new MSGError('CYCLE', `${label} chain exceeds ${capacityLabel}`, {
				limit,
			})
		}
		visited.add(sector)
	}

	// === FAT (Block Allocation Table)

	#batCountInHeader(): number {
		const max = (MSG_SECTOR_SIZE - MSG_HEADER_BAT_START_OFFSET) / 4
		return Math.min(this.#batCount, max)
	}

	#readBat(): number[] {
		const count = this.#batCountInHeader()
		return Array.from({ length: count }, (_, index) =>
			this.#view.getInt32(MSG_HEADER_BAT_START_OFFSET + index * 4, true),
		)
	}

	#blockOffset(sector: number): number {
		if (sector < 0 || sector >= this.#totalSectors) {
			throw new MSGError('MALFORMED', `Sector index out of range: ${sector}`, {
				sector,
				totalSectors: this.#totalSectors,
			})
		}
		return (sector + 1) * this.#bigBlockSize
	}

	#blockValueAt(sector: number, index: number): number {
		const offset = this.#blockOffset(sector) + 4 * index
		this.#assertBounds(offset, 4)
		return this.#view.getInt32(offset, true)
	}

	#nextBlockInner(offset: number, table: number[]): number {
		const block = Math.floor(offset / this.#bigBlockLength)
		const index = offset % this.#bigBlockLength
		const sector = table[block]
		if (sector === undefined) return MSG_END_OF_CHAIN
		return this.#blockValueAt(sector, index)
	}

	#nextBlock(offset: number): number {
		return this.#nextBlockInner(offset, this.#bat)
	}

	#nextBlockSmall(offset: number): number {
		return this.#nextBlockInner(offset, this.#sbat)
	}

	// === SBAT (Small Block Allocation Table)

	#readSbat(): number[] {
		const visited = new Set<number>()
		const steps: Array<{ readonly sector: number; readonly next: number }> = []
		while (steps.length < this.#sbatCount) {
			const startIndex = steps.at(-1)?.next ?? this.#sbatStart
			if (startIndex === MSG_END_OF_CHAIN) break
			this.#trackSector(visited, startIndex, 'SBAT', this.#totalSectors, 'total sector count')
			steps.push({ sector: startIndex, next: this.#nextBlock(startIndex) })
		}
		return steps.map((step) => step.sector)
	}

	// === XBAT (Extended BAT / DIFAT)

	#readXbat(): void {
		const headerBatCount = this.#batCountInHeader()
		const steps: Array<{ readonly next: number; readonly sectors: readonly number[] }> = []
		const visited = new Set<number>()

		while (steps.length < this.#xbatCount) {
			const i = steps.length
			const nextSector = steps.at(-1)?.next ?? this.#xbatStart
			const remaining = Math.max(0, this.#batCount - headerBatCount - i * this.#xBlockLength)
			this.#trackSector(visited, nextSector, 'XBAT', this.#totalSectors, 'total sector count')
			const blockOffset = this.#blockOffset(nextSector)
			this.#assertBounds(blockOffset, this.#bigBlockSize)
			const toProcess = Math.min(remaining, this.#xBlockLength)
			const sectors: number[] = []

			for (const j of Array.from({ length: Math.max(0, toProcess) }, (_, index) => index)) {
				const sector = this.#view.getInt32(blockOffset + j * 4, true)
				if (sector === MSG_UNUSED_BLOCK || sector === MSG_END_OF_CHAIN) break
				sectors.push(sector)
			}
			const next = this.#view.getInt32(blockOffset + this.#xBlockLength * 4, true)
			steps.push({ next, sectors })
			if (next === MSG_UNUSED_BLOCK || next === MSG_END_OF_CHAIN) break
		}
		for (const step of steps) {
			for (const sector of step.sectors) this.#bat.push(sector)
		}
	}

	// === Directory Entry Parsing

	#readEntryName(offset: number): string {
		const nameBytes = this.#view.getUint16(offset + MSG_PROP_NAME_SIZE_OFFSET, true)
		if (nameBytes < 2) return ''
		// The fixed 64-byte CFB name field holds at most 32 UTF-16 units
		// including the NUL terminator, so an untrusted name-size field is
		// clamped to that field's own capacity before it is ever read; an odd size reads the whole
		// code units it holds.
		const charCount = Math.min(Math.floor(nameBytes / 2) - 1, MSG_BURNER_NAME_MAX)
		return truncateAtNull(readUTF16String(this.#view, offset, charCount))
	}

	#readDirectoryEntry(offset: number): MSGDirectoryEntry {
		const v = this.#view
		return {
			category: v.getUint8(offset + MSG_PROP_CATEGORY_OFFSET),
			name: this.#readEntryName(offset),
			previous: v.getInt32(offset + MSG_PROP_PREVIOUS_PROPERTY_OFFSET, true),
			next: v.getInt32(offset + MSG_PROP_NEXT_PROPERTY_OFFSET, true),
			child: v.getInt32(offset + MSG_PROP_CHILD_PROPERTY_OFFSET, true),
			start: v.getInt32(offset + MSG_PROP_START_BLOCK_OFFSET, true),
			size: v.getUint32(offset + MSG_PROP_SIZE_OFFSET, true),
		}
	}

	#readProperties(propertyStart: number): MSGDirectoryEntry[] {
		const steps: Array<{
			readonly next: number
			readonly entries: readonly MSGDirectoryEntry[]
		}> = []
		const visited = new Set<number>()

		while (true) {
			const currentSector = steps.at(-1)?.next ?? propertyStart
			if (currentSector === MSG_END_OF_CHAIN) break
			this.#trackSector(
				visited,
				currentSector,
				'Property',
				this.#totalSectors,
				'total sector count',
			)
			const entryCount = this.#bigBlockSize / MSG_DIRECTORY_ENTRY_SIZE
			const start = this.#blockOffset(currentSector)
			const props: MSGDirectoryEntry[] = []

			for (const i of Array.from({ length: entryCount }, (_, index) => index)) {
				const offset = start + i * MSG_DIRECTORY_ENTRY_SIZE
				if (offset + MSG_DIRECTORY_ENTRY_SIZE > this.#byteLength) break
				const entryCategory = this.#view.getUint8(offset + MSG_PROP_CATEGORY_OFFSET)

				if (
					entryCategory === MSG_CATEGORY_ROOT ||
					entryCategory === MSG_CATEGORY_DIRECTORY ||
					entryCategory === MSG_CATEGORY_DOCUMENT
				) {
					props.push(this.#readDirectoryEntry(offset))
				} else {
					props.push({
						category: entryCategory,
						name: '',
						previous: -1,
						next: -1,
						child: -1,
						start: 0,
						size: 0,
					})
				}
			}
			steps.push({ next: this.#nextBlock(currentSector), entries: props })
		}

		const props = steps.flatMap((step) => step.entries)
		if (props.length > 0) {
			// marks sized by the entry count hold a directory past the host's 2^24-member set limit
			const reached = new Uint8Array(props.length)
			reached[0] = 1
			this.#buildHierarchy(props, 0, reached, new Int32Array(props.length), 0)
		}
		return props
	}

	// `reached` marks every entry the walk has reached, the root included, so each entry is walked
	// once; `named` marks an entry with 1 plus the index of the storage whose sibling tree names it
	#buildHierarchy(
		props: MSGDirectoryEntry[],
		nodeIndex: number,
		reached: Uint8Array,
		named: Int32Array,
		depth: number,
	): void {
		const node = props[nodeIndex]
		if (node === undefined || node.child === MSG_PROP_NO_INDEX) return

		if (depth > MSG_MAX_HIERARCHY_DEPTH) {
			throw new MSGError('CYCLE', 'Directory hierarchy nesting exceeds maximum depth', {
				depth,
				max: MSG_MAX_HIERARCHY_DEPTH,
			})
		}
		const children: number[] = []
		const owner = nodeIndex + 1
		this.#nameSibling(named, owner, node.child)
		const stack: Array<{ readonly emit: boolean; readonly index: number }> = [
			{ emit: false, index: node.child },
		]

		while (stack.length > 0) {
			const step = stack.pop()
			if (step === undefined) break
			const current = props[step.index]
			if (current === undefined) continue

			if (step.emit) {
				children.push(step.index)
			} else {
				if (reached[step.index] === 1) {
					throw new MSGError(
						'CYCLE',
						`Directory tree reaches property index ${step.index} twice; each entry belongs to one storage`,
						{ index: step.index },
					)
				}
				reached[step.index] = 1
				if (current.category === MSG_CATEGORY_DIRECTORY) {
					this.#buildHierarchy(props, step.index, reached, named, depth + 1)
				}
				if (current.next !== MSG_PROP_NO_INDEX) {
					if (this.#nameSibling(named, owner, current.next)) {
						throw new MSGError(
							'CYCLE',
							`Directory sibling chain revisits property index ${current.next}`,
							{
								index: current.next,
							},
						)
					}
					stack.push({ emit: false, index: current.next })
				}
				stack.push({ emit: true, index: step.index })
				if (current.previous !== MSG_PROP_NO_INDEX) {
					if (this.#nameSibling(named, owner, current.previous)) {
						throw new MSGError(
							'CYCLE',
							`Directory sibling chain revisits property index ${current.previous}`,
							{ index: current.previous },
						)
					}
					stack.push({ emit: false, index: current.previous })
				}
			}
		}
		// burnCFB writes siblings in MS-CFB name order, so a parse reads them in that order whatever the tree's shape
		props[nodeIndex] = {
			...node,
			children: children.toSorted((left, right) =>
				compareCFBName(props[left]?.name ?? '', props[right]?.name ?? ''),
			),
		}
	}

	// marks `index` named in the tree `owner` walks and answers whether that tree named it before
	#nameSibling(named: Int32Array, owner: number, index: number): boolean {
		if (index < 0 || index >= named.length) return false
		const before = named[index] === owner
		named[index] = owner
		return before
	}

	// === Sector ownership (MS-CFB: each sector and mini sector belongs to one chain)

	// runs once, before any stream read: the root's mini-stream container, which sits on the FAT
	// whatever its size, and every stream the tree reaches with a positive size claim exactly the
	// sectors their sizes need, each link's needed bytes inside the file or, for a mini link, inside
	// the root entry's size, so every later read stays inside them; every read finds its entry
	// through the tree, so an entry outside it is never read and claims nothing
	#claimSectors(): void {
		this.#claims = new Int32Array(this.#totalSectors)
		this.#miniClaims = new Int32Array(this.#sbat.length * this.#bigBlockLength)
		for (const index of this.#reachEntries(0)) {
			const entry = this.#properties[index]
			if (entry === undefined || entry.size === 0) continue
			if (index > 0 && entry.category !== MSG_CATEGORY_DOCUMENT) continue
			if (entry.size > this.#byteLength) {
				throw new MSGError('MALFORMED', 'Directory entry size exceeds file bounds', {
					index,
					size: entry.size,
					byteLength: this.#byteLength,
				})
			}
			this.#claimChain(index, entry, index > 0 && entry.size < MSG_MINI_STREAM_CUTOFF)
		}
	}

	#claimChain(index: number, entry: MSGDirectoryEntry, mini: boolean): void {
		const claims = mini ? this.#miniClaims : this.#claims
		const unit = mini ? MSG_MINI_SECTOR_SIZE : this.#bigBlockSize
		const count = Math.ceil(entry.size / unit)
		// a mini sector's bytes sit in the mini stream, which ends at the root entry's size
		const limit = mini ? (this.#properties[0]?.size ?? 0) : this.#byteLength
		const visited = new Set<number>()
		let sector = entry.start
		for (let link = 0; link < count; link++) {
			if (sector < 0 || sector >= claims.length) {
				throw new MSGError(
					'MALFORMED',
					`Directory entry ${index} chain ends at link ${link} of the ${count} its size needs`,
					{ index, sector, link, count, mini },
				)
			}
			const end = (mini ? sector : sector + 1) * unit + Math.min(unit, entry.size - link * unit)
			if (end > limit) {
				throw new MSGError(
					'MALFORMED',
					`Directory entry ${index} link ${link} needs bytes to offset ${end} of the ${mini ? 'mini stream' : 'file'}, which holds ${limit}`,
					{ index, sector, link, end, limit, mini },
				)
			}
			this.#trackSector(
				visited,
				sector,
				mini ? 'Small block' : 'Entry block',
				claims.length,
				mini ? 'mini-FAT capacity' : 'total sector count',
			)
			const owner = claims[sector] ?? 0
			if (owner !== 0) {
				throw new MSGError(
					'MALFORMED',
					`Directory entry ${index} claims ${mini ? 'mini sector' : 'sector'} ${sector}, which entry ${owner - 1} holds`,
					{ index, sector, owner: owner - 1, mini },
				)
			}
			claims[sector] = index + 1
			sector = link + 1 < count ? this.#nextLink(sector, mini) : sector
		}
	}

	// #buildHierarchy refused an entry reached twice and bounded the depth, so this recursion ends
	#reachEntries(index: number): readonly number[] {
		return [
			index,
			...(this.#properties[index]?.children ?? []).flatMap((child) => this.#reachEntries(child)),
		]
	}

	#nextLink(sector: number, mini: boolean): number {
		return mini ? this.#nextBlockSmall(sector) : this.#nextBlock(sector)
	}

	// === Big Block Table (mini-stream container chain)

	#buildBigBlockTable(): number[] {
		const rootProp = this.#properties[0]
		if (rootProp === undefined) return []
		return this.#walkChain(rootProp.start, Math.ceil(rootProp.size / this.#bigBlockSize), false)
	}

	// walks the `count` links #claimSectors admitted from `start`, and reads no link past the last
	#walkChain(start: number, count: number, mini: boolean): number[] {
		const steps: Array<{ readonly sector: number; readonly next: number }> = []
		while (steps.length < count) {
			const sector = steps.at(-1)?.next ?? start
			steps.push({
				sector,
				next: steps.length + 1 < count ? this.#nextLink(sector, mini) : MSG_END_OF_CHAIN,
			})
		}
		return steps.map((step) => step.sector)
	}

	// === Data Reading

	#readSmallBlockData(
		startBlock: number,
		blockSize: number,
		dest: Uint8Array,
		destOffset: number,
	): void {
		const byteOffset = startBlock * MSG_MINI_SECTOR_SIZE
		const bigBlockNumber = Math.floor(byteOffset / this.#bigBlockSize)
		const bigBlockOffset = byteOffset % this.#bigBlockSize

		const sector = this.#bigBlockTable[bigBlockNumber]
		if (sector === undefined) return
		const start = this.#blockOffset(sector) + bigBlockOffset
		this.#assertBounds(start, blockSize)
		const src = new Uint8Array(this.#view.buffer, this.#view.byteOffset + start, blockSize)
		dest.set(src, destOffset)
	}

	#readSmallChainData(entry: MSGDirectoryEntry, chain: number[]): Uint8Array {
		const result = new Uint8Array(entry.size)
		for (const [index, block] of chain.entries()) {
			const idx = Math.min(index * MSG_MINI_SECTOR_SIZE, result.length)
			const readLen = Math.min(result.length - idx, MSG_MINI_SECTOR_SIZE)
			this.#readSmallBlockData(block, readLen, result, idx)
		}
		return result
	}

	#smallBlockChain(entry: MSGDirectoryEntry): number[] {
		return this.#walkChain(entry.start, Math.ceil(entry.size / MSG_MINI_SECTOR_SIZE), true)
	}

	// #claimSectors admitted the size, the chain, and each link's bytes of every stream entry this reads
	#readEntry(entry: MSGDirectoryEntry): Uint8Array {
		if (entry.size === 0) return new Uint8Array(0)
		if (entry.size < MSG_MINI_STREAM_CUTOFF) {
			return this.#readSmallChainData(entry, this.#smallBlockChain(entry))
		}
		const result = new Uint8Array(entry.size)
		const chain = this.#walkChain(entry.start, Math.ceil(entry.size / this.#bigBlockSize), false)
		for (const [index, sector] of chain.entries()) {
			const position = index * this.#bigBlockSize
			const start = this.#blockOffset(sector)
			const partSize = Math.min(entry.size - position, this.#bigBlockSize)
			this.#assertBounds(start, partSize)
			result.set(
				new Uint8Array(this.#view.buffer, this.#view.byteOffset + start, partSize),
				position,
			)
		}
		return result
	}

	// === Field Extraction

	#extractFields(): MSGFieldData {
		const root = this.#properties[0]
		if (root === undefined) {
			throw new MSGError('MALFORMED', 'MSG file has no root directory entry')
		}
		return this.#toFieldData(this.#readStorage(root, 'msg', 32, FALLBACK_CHARSET))
	}

	// the property stream reads first: its messageCodepage decodes every PT_STRING8 stream beside it
	#readStorage(
		storage: MSGDirectoryEntry,
		category: MSGFieldAccumulator['category'],
		headerSize: number,
		inherited: string,
	): MSGFieldAccumulator {
		const children = (storage.children ?? []).flatMap((index) => {
			const child = this.#properties[index]
			return child === undefined ? [] : [{ index, child }]
		})
		const streams = children.filter(({ child }) => child.category === MSG_CATEGORY_DOCUMENT)
		const storages = children.filter(({ child }) => child.category === MSG_CATEGORY_DIRECTORY)
		const properties = streams.find(({ child }) => child.name === '__properties_version1.0')
		const records = properties === undefined ? new Uint8Array(0) : this.#readEntry(properties.child)
		const { fixed, codepage, embeds } = this.#foldPropertyStream(records, headerSize)
		const label =
			this.#options.encoding ?? (isNumber(codepage) ? resolveCodepage(codepage) : inherited)
		const documents = streams.filter(({ child }) => child.name.startsWith(MSG_PREFIX_DOCUMENT))
		const data = documents.find(
			({ child }) => this.#readTag(child).slice(0, 4) === MSG_FIELD_CLASS_ATTACHMENT_DATA,
		)
		const values = documents.flatMap(({ child }) =>
			child === data?.child ? [] : this.#readDocument(child, label),
		)
		const object = storages.find(
			({ child }) => this.#readTag(child).slice(4) === MSG_FIELD_DIR_TYPE_INNER_MSG,
		)
		// PidTagAttachMethod afEmbeddedMessage (MS-OXCMSG § 2.2.2.9); afStorage shares the storage name
		const embedded = object !== undefined && embeds
		// a value stream's pair follows the property stream's, so it wins a name both carry
		return {
			...fixed,
			...Object.fromEntries(values),
			category,
			...(category === 'msg'
				? {
						attachments: storages.flatMap(({ child }) =>
							child.name.startsWith(MSG_PREFIX_ATTACHMENT)
								? [this.#readStorage(child, 'attachment', 8, label)]
								: [],
						),
						recipients: storages.flatMap(({ child }) =>
							child.name.startsWith(MSG_PREFIX_RECIPIENT)
								? [this.#readStorage(child, 'recipient', 8, label)]
								: [],
						),
					}
				: {}),
			...(data === undefined ? {} : { entry: data.index, length: data.child.size }),
			...(object === undefined ? {} : { folder: object.index }),
			...(embedded
				? { embedded: true, nested: this.#readStorage(object.child, 'msg', 24, label) }
				: {}),
		}
	}

	// narrows an unknown-typed mutable field to a string
	#string(mutable: MSGFieldAccumulator, key: string): string | undefined {
		const value = mutable[key]
		return isString(value) ? value : undefined
	}

	// narrows an unknown-typed mutable field to a number
	#number(mutable: MSGFieldAccumulator, key: string): number | undefined {
		const value = mutable[key]
		return isNumber(value) ? value : undefined
	}

	// narrows an unknown-typed mutable field to a boolean
	#boolean(mutable: MSGFieldAccumulator, key: string): boolean | undefined {
		const value = mutable[key]
		return isBoolean(value) ? value : undefined
	}

	// narrows an unknown-typed mutable field to binary content
	#binary(mutable: MSGFieldAccumulator, key: string): Uint8Array | undefined {
		const value = mutable[key]
		return isUint8Array(value) ? value : undefined
	}

	// narrows an unknown-typed mutable field to a recipient role
	#role(mutable: MSGFieldAccumulator, key: string): MSGRecipientRole | undefined {
		const value = mutable[key]
		return value === 'to' || value === 'cc' || value === 'bcc' ? value : undefined
	}

	// builds the readonly public MSGFieldData explicitly, field by field,
	// from the mutable accumulator - no type assertions
	#toFieldData(mutable: MSGFieldAccumulator): MSGFieldData {
		const attachmentsSource = mutable.attachments
		const attachments =
			attachmentsSource === undefined
				? undefined
				: attachmentsSource.map((entry) => this.#toFieldData(entry))
		const recipientsSource = mutable.recipients
		const recipients =
			recipientsSource === undefined
				? undefined
				: recipientsSource.map((entry) => this.#toFieldData(entry))
		const innerSource = mutable.nested
		const nested = innerSource === undefined ? undefined : this.#toFieldData(innerSource)

		const entries = [
			// email properties
			['subject', this.#string(mutable, 'subject')],
			['senderName', this.#string(mutable, 'senderName')],
			['senderEmail', this.#string(mutable, 'senderEmail')],
			['senderAddressType', this.#string(mutable, 'senderAddressType')],
			['senderSMTPAddress', this.#string(mutable, 'senderSMTPAddress')],
			['sentRepresentingSMTPAddress', this.#string(mutable, 'sentRepresentingSMTPAddress')],
			['body', this.#string(mutable, 'body')],
			['headers', this.#string(mutable, 'headers')],
			['bodyHTML', this.#string(mutable, 'bodyHTML')],
			['html', this.#binary(mutable, 'html')],
			['compressedRTF', this.#binary(mutable, 'compressedRTF')],
			['messageClass', this.#string(mutable, 'messageClass')],
			['messageFlags', this.#number(mutable, 'messageFlags')],
			['messageId', this.#string(mutable, 'messageId')],
			['internetCodepage', this.#number(mutable, 'internetCodepage')],
			['messageCodepage', this.#number(mutable, 'messageCodepage')],
			['messageLocaleId', this.#number(mutable, 'messageLocaleId')],
			['clientSubmitTime', this.#string(mutable, 'clientSubmitTime')],
			['messageDeliveryTime', this.#string(mutable, 'messageDeliveryTime')],
			['creationTime', this.#string(mutable, 'creationTime')],
			['lastModificationTime', this.#string(mutable, 'lastModificationTime')],
			['lastModifierName', this.#string(mutable, 'lastModifierName')],
			['creatorSMTPAddress', this.#string(mutable, 'creatorSMTPAddress')],
			['lastModifierSMTPAddress', this.#string(mutable, 'lastModifierSMTPAddress')],
			['preview', this.#string(mutable, 'preview')],
			['conversationTopic', this.#string(mutable, 'conversationTopic')],
			['normalizedSubject', this.#string(mutable, 'normalizedSubject')],
			// recipient properties
			['name', this.#string(mutable, 'name')],
			['email', this.#string(mutable, 'email')],
			['addressType', this.#string(mutable, 'addressType')],
			['smtpAddress', this.#string(mutable, 'smtpAddress')],
			['role', this.#role(mutable, 'role')],
			// attachment properties
			['extension', this.#string(mutable, 'extension')],
			['fileNameShort', this.#string(mutable, 'fileNameShort')],
			['fileName', this.#string(mutable, 'fileName')],
			['contentId', this.#string(mutable, 'contentId')],
			['attachmentHidden', this.#boolean(mutable, 'attachmentHidden')],
			['mimeType', this.#string(mutable, 'mimeType')],
			['length', mutable.length],
			['entry', mutable.entry],
			['folder', mutable.folder],
			['embedded', mutable.embedded],
			['nested', nested],
			['attachments', attachments],
			['recipients', recipients],
			// contact properties
			['departmentName', this.#string(mutable, 'departmentName')],
			['middleName', this.#string(mutable, 'middleName')],
			['generation', this.#string(mutable, 'generation')],
			['surname', this.#string(mutable, 'surname')],
			['givenName', this.#string(mutable, 'givenName')],
			['companyName', this.#string(mutable, 'companyName')],
			['jobTitle', this.#string(mutable, 'jobTitle')],
			['location', this.#string(mutable, 'location')],
			['postalAddress', this.#string(mutable, 'postalAddress')],
			['streetAddress', this.#string(mutable, 'streetAddress')],
			['postalCode', this.#string(mutable, 'postalCode')],
			['country', this.#string(mutable, 'country')],
			['stateOrProvince', this.#string(mutable, 'stateOrProvince')],
			['homePhone', this.#string(mutable, 'homePhone')],
			['mobilePhone', this.#string(mutable, 'mobilePhone')],
			['businessPhone', this.#string(mutable, 'businessPhone')],
			['businessFax', this.#string(mutable, 'businessFax')],
			['businessHomePage', this.#string(mutable, 'businessHomePage')],
			['namePrefix', this.#string(mutable, 'namePrefix')],
			['homeAddressCity', this.#string(mutable, 'homeAddressCity')],
			// appointment / calendar properties
			['appointmentStart', this.#string(mutable, 'appointmentStart')],
			['appointmentEnd', this.#string(mutable, 'appointmentEnd')],
			['clipStart', this.#string(mutable, 'clipStart')],
			['clipEnd', this.#string(mutable, 'clipEnd')],
			['timeZoneDescription', this.#string(mutable, 'timeZoneDescription')],
			['appointmentLocation', this.#string(mutable, 'appointmentLocation')],
			['appointmentOldLocation', this.#string(mutable, 'appointmentOldLocation')],
			['globalAppointmentId', this.#string(mutable, 'globalAppointmentId')],
			// PidLid - common
			['votingResponse', this.#string(mutable, 'votingResponse')],
			['internetAccountName', this.#string(mutable, 'internetAccountName')],
			// PidLid - address
			['yomiFirstName', this.#string(mutable, 'yomiFirstName')],
			['yomiLastName', this.#string(mutable, 'yomiLastName')],
			['yomiCompanyName', this.#string(mutable, 'yomiCompanyName')],
			['primaryEmailAddress', this.#string(mutable, 'primaryEmailAddress')],
			['primaryEmailDisplayName', this.#string(mutable, 'primaryEmailDisplayName')],
			['primaryEmailOriginalDisplayName', this.#string(mutable, 'primaryEmailOriginalDisplayName')],
			['fileUnder', this.#string(mutable, 'fileUnder')],
			['workAddressCity', this.#string(mutable, 'workAddressCity')],
			['workAddressStreet', this.#string(mutable, 'workAddressStreet')],
			['workAddressState', this.#string(mutable, 'workAddressState')],
			['workAddressPostalCode', this.#string(mutable, 'workAddressPostalCode')],
			['workAddressCountry', this.#string(mutable, 'workAddressCountry')],
			['workAddressCountryCode', this.#string(mutable, 'workAddressCountryCode')],
			['addressCountryCode', this.#string(mutable, 'addressCountryCode')],
			['contactWebPage', this.#string(mutable, 'contactWebPage')],
			['workAddress', this.#string(mutable, 'workAddress')],
			['instantMessagingAddress', this.#string(mutable, 'instantMessagingAddress')],
			['fax1AddressType', this.#string(mutable, 'fax1AddressType')],
			['fax1EmailAddress', this.#string(mutable, 'fax1EmailAddress')],
			['fax1OriginalDisplayName', this.#string(mutable, 'fax1OriginalDisplayName')],
			['fax2AddressType', this.#string(mutable, 'fax2AddressType')],
			['fax2EmailAddress', this.#string(mutable, 'fax2EmailAddress')],
			['fax2OriginalDisplayName', this.#string(mutable, 'fax2OriginalDisplayName')],
			['fax3AddressType', this.#string(mutable, 'fax3AddressType')],
			['fax3EmailAddress', this.#string(mutable, 'fax3EmailAddress')],
			['fax3OriginalDisplayName', this.#string(mutable, 'fax3OriginalDisplayName')],
		] satisfies ReadonlyArray<
			{ [K in keyof MSGFieldData]-?: readonly [K, MSGFieldData[K]] }[keyof MSGFieldData]
		>

		const fields: MSGFieldData = { category: mutable.category }
		for (const [key, value] of entries) {
			if (value !== undefined) Object.assign(fields, { [key]: value })
		}
		return fields
	}

	// the property tag a `__substg1.0_` name carries, as eight lowercase hex digits
	#readTag(entry: MSGDirectoryEntry): string {
		return entry.name
			.substring(MSG_PREFIX_DOCUMENT.length + 2, MSG_PREFIX_DOCUMENT.length + 10)
			.toLowerCase()
	}

	// the first messageCodepage record names the codepage, an attachMethod record of 5 marks an
	// embedded message, and the last record that carries a name keys it
	#foldPropertyStream(
		bytes: Uint8Array,
		headerSize: number,
	): {
		readonly fixed: Record<string, unknown>
		readonly codepage: unknown
		readonly embeds: boolean
	} {
		return {
			fixed: Object.fromEntries(this.#readRecords(bytes, headerSize)),
			codepage: this.#readRecords(bytes, headerSize).find(
				([key]) => key === 'messageCodepage',
			)?.[1],
			embeds: this.#readRecords(bytes, headerSize).some(
				([key, value]) => key === 'attachMethod' && value === 5,
			),
		}
	}

	// the named pairs of the records before the first zero tag, read in place, so no array holds one
	// element per record; a view as long as the record count iterates the record indexes
	#readRecords(
		bytes: Uint8Array,
		headerSize: number,
	): IteratorObject<readonly [string, unknown], undefined, unknown> {
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
		const count = Math.floor(Math.max(0, bytes.length - headerSize) / 16)
		const end =
			bytes
				.subarray(0, count)
				.keys()
				.find((index) => view.getUint32(headerSize + index * 16, true) === 0) ?? count
		return bytes
			.subarray(0, end)
			.keys()
			.flatMap((index) =>
				this.#readRecord(
					bytes,
					headerSize + index * 16,
					view.getUint32(headerSize + index * 16, true),
				),
			)
	}

	// fixed-size values only: a variable-size value lives in its own stream
	#readRecord(
		bytes: Uint8Array,
		offset: number,
		tag: number,
	): ReadonlyArray<readonly [string, unknown]> {
		const hex = toHexLower(tag >>> 0, 8)
		const decodeAs = MSG_FIELD_TYPES[hex.slice(4)]
		if (decodeAs === 'string' || decodeAs === 'unicode' || decodeAs === 'binary') return []
		return this.#decodePair(
			tag,
			hex,
			this.#decodeValue(decodeAs, bytes.subarray(offset + 8, offset + 16)),
		)
	}

	#readDocument(
		entry: MSGDirectoryEntry,
		label: string,
	): ReadonlyArray<readonly [string, unknown]> {
		const tag = Number(`0x${this.#readTag(entry)}`)
		if (!isFiniteNumber(tag)) return []
		const hex = toHexLower(tag >>> 0, 8)
		const decodeAs = MSG_FIELD_TYPES[hex.slice(4)]
		const bytes = this.#readEntry(entry)
		return this.#decodePair(
			tag,
			hex,
			decodeAs === 'string'
				? truncateAtNull(decodeText(bytes, label) ?? '')
				: this.#decodeValue(decodeAs, bytes),
		)
	}

	// keys a value by the name the package maps its tag (`hex`) to, never by a name the file supplies
	#decodePair(
		tag: number,
		hex: string,
		decoded: unknown,
	): ReadonlyArray<readonly [string, unknown]> {
		const named = this.#named.get(tag >>> 16)
		const key =
			named?.set !== undefined && named.lid !== undefined
				? MSG_PIDLIDS[named.set]?.[named.lid]
				: (MSG_FIELD_FULL_NAMES[hex] ?? MSG_FIELD_NAMES[hex.slice(0, 4)])
		if (key === undefined) return []
		const value =
			key === 'role' && isNumber(decoded)
				? decoded === MSG_MAPI_RECIPIENT_TO
					? ('to' satisfies MSGRecipientRole)
					: decoded === MSG_MAPI_RECIPIENT_CC
						? ('cc' satisfies MSGRecipientRole)
						: decoded === MSG_MAPI_RECIPIENT_BCC
							? ('bcc' satisfies MSGRecipientRole)
							: decoded
				: decoded
		return [[key, value]]
	}

	#decodeValue(decodeAs: string | undefined, bytes: Uint8Array): unknown {
		if (decodeAs === 'unicode') {
			const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
			return truncateAtNull(readUTF16String(view, 0, Math.floor(bytes.length / 2)))
		}
		if (decodeAs === 'integer' && bytes.length >= 4) {
			return new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint32(0, true)
		}
		if (decodeAs === 'boolean' && bytes.length >= 2) {
			return new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint16(0, true) !== 0
		}
		if (decodeAs === 'time' && bytes.length >= 8) {
			const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
			return fileTimeToUTCString(view.getUint32(0, true), view.getUint32(4, true))
		}
		return bytes
	}

	// === Named Property Mapping (__nameid_version1.0, MS-OXMSG § 2.2.3)

	// a string-named entry maps to nothing, because only a name MSG_PIDLIDS holds keys a field
	#readNamedProperties(): ReadonlyMap<number, MSGNameIdEntry> {
		const storage = this.#nameStorages[0]
		const streams = (storage?.children ?? []).flatMap((index) => {
			const child = this.#properties[index]
			return child?.category === MSG_CATEGORY_DOCUMENT && child.name.startsWith(MSG_PREFIX_DOCUMENT)
				? [[this.#readTag(child), child] as const]
				: []
		})
		const guids = streams.find(([tag]) => tag === '00020102')?.[1]
		const entries = streams.find(([tag]) => tag === '00030102')?.[1]
		if (guids === undefined || entries === undefined) return new Map()
		const guidTable = this.#readEntry(guids)
		const entryTable = this.#readEntry(entries)
		const view = new DataView(entryTable.buffer, entryTable.byteOffset, entryTable.length)
		// the 15-bit GUID index names at most 32768 sets, the first three fixed, so no later GUID is read
		const sets = [
			undefined,
			'00020328-0000-0000-c000-000000000046',
			'00020329-0000-0000-c000-000000000046',
			...Array.from(
				{ length: Math.min(Math.floor(guidTable.length / 16), 2 ** 15 - 3) },
				(_, index) => readMicrosoftUUID(guidTable, 16 * index),
			),
		]
		// a view as long as the entry count iterates the entry indexes with no array of them
		return new Map(
			entryTable
				.subarray(0, Math.floor(entryTable.length / 8))
				.keys()
				.flatMap((index) => {
					const offset = index * 8
					const indexAndKind = view.getUint16(offset + 4, true)
					// the low bit of the index-and-kind field marks a string name (MS-OXMSG § 2.2.3.1.2)
					if ((indexAndKind & 1) !== 0) return []
					const set = sets[indexAndKind >>> 1]
					return set === undefined
						? []
						: [
								[
									0x8000 | view.getUint16(offset + 6, true),
									{ named: false, set, lid: view.getUint32(offset, true) },
								] as const,
							]
				}),
		)
	}

	// === Burner Entry Assembly (CFB reconstitution for top-level burn and embedded MSG)

	// `embedded` burns an embedded message's storage standalone, carrying `codepage` when it is set
	#burnFolder(
		folder: MSGDirectoryEntry,
		embedded: boolean,
		codepage: number | undefined,
	): Uint8Array {
		const tree = this.#collectBurnerEntries(folder, 1, embedded, codepage)
		return burnCFB([
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, length: 0, children: tree.children },
			...tree.entries,
		])
	}

	// flattens the entries below a folder depth-first from index `start`
	#collectBurnerEntries(
		folder: MSGDirectoryEntry,
		start: number,
		embedded: boolean,
		codepage: number | undefined,
	): { readonly children: readonly number[]; readonly entries: readonly MSGBurnerEntry[] } {
		const members = (folder.children ?? []).flatMap((index) => {
			const child = this.#properties[index]
			return child === undefined ? [] : [child]
		})
		const streams = members
			.filter((child) => child.category === MSG_CATEGORY_DOCUMENT)
			.map((child): MSGBurnerEntry => {
				const padded = embedded && child.name === '__properties_version1.0'
				return {
					name: child.name,
					category: MSG_CATEGORY_DOCUMENT,
					provider: padded
						? this.#readPaddedEntry.bind(this, child, codepage)
						: this.#readEntry.bind(this, child),
					length: padded ? computePaddedLength(child.size, codepage) : child.size,
				}
			})
		// an embedded message carries no __nameid_version1.0 of its own, so a standalone burn takes the root's
		const named = embedded ? this.#nameStorages : []
		const storages = [
			...named,
			...members.filter((child) => child.category === MSG_CATEGORY_DIRECTORY),
		]
		const steps: Array<{
			readonly index: number
			readonly end: number
			readonly entries: readonly MSGBurnerEntry[]
		}> = []
		for (const storage of storages) {
			const index = steps.at(-1)?.end ?? start + streams.length
			const tree = this.#collectBurnerEntries(storage, index + 1, false, undefined)
			steps.push({
				index,
				end: index + 1 + tree.entries.length,
				entries: [
					{
						name: storage.name,
						category: MSG_CATEGORY_DIRECTORY,
						length: 0,
						children: tree.children,
					},
					...tree.entries,
				],
			})
		}
		return {
			children: [...streams.map((_, offset) => start + offset), ...steps.map((step) => step.index)],
			entries: [...streams, ...steps.flatMap((step) => step.entries)],
		}
	}

	// widens an embedded message's 24-byte property header to the top-level 32 bytes, zero-filling a
	// header the stream cuts short, then appends PidTagMessageCodepage (0x3FFD0003, PT_LONG, flags
	// readable and writable) when `codepage` is set
	#readPaddedEntry(entry: MSGDirectoryEntry, codepage: number | undefined): Uint8Array {
		const source = this.#readEntry(entry)
		const target = new Uint8Array(computePaddedLength(entry.size, codepage))
		target.set(source.subarray(0, 24), 0)
		target.set(source.subarray(24), 32)
		if (codepage !== undefined) {
			const view = new DataView(target.buffer)
			view.setUint32(target.length - 16, MSG_TAG_MESSAGE_CODEPAGE, true)
			view.setUint32(target.length - 12, MSG_PROPERTY_FLAGS, true)
			view.setUint32(target.length - 8, codepage, true)
		}
		return target
	}
}
