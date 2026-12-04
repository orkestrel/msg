import type { MSGFieldType } from './types.js'

// === MSGReader

/**
 * Holds the 8-byte CFB/OLE2 magic signature (`D0 CF 11 E0 A1 B1 1A E1`) a `.msg` file must
 * open with.
 */
export const MSG_FILE_HEADER: readonly number[] = Object.freeze([
	0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1,
])

/**
 * Names the FAT and mini-FAT sentinel for an unallocated sector (`-1`).
 */
export const MSG_UNUSED_BLOCK = -1

/**
 * Names the FAT and mini-FAT sentinel marking a sector chain's end (`-2`).
 */
export const MSG_END_OF_CHAIN = -2

/**
 * Holds the standard CFB sector size in bytes (512), read when the header's
 * sector shift is `MSG_S_BIG_BLOCK_MARK` and written by every burn.
 */
export const MSG_SECTOR_SIZE = 0x0200

/**
 * Holds the header sector-shift value selecting `MSG_SECTOR_SIZE`, `9` (the byte at offset 30).
 */
export const MSG_S_BIG_BLOCK_MARK = 9

/**
 * Holds the large CFB sector size in bytes (4096), read when the header's sector shift is
 * `MSG_L_BIG_BLOCK_MARK`.
 */
export const MSG_L_BIG_BLOCK_SIZE = 0x1000

/**
 * Holds the header sector-shift value selecting `MSG_L_BIG_BLOCK_SIZE`, `12` (the byte at offset 30).
 */
export const MSG_L_BIG_BLOCK_MARK = 12

/**
 * Holds the CFB mini-stream sector size in bytes (64), read by the parse path and written by
 * every burn.
 */
export const MSG_MINI_SECTOR_SIZE = 0x0040

/**
 * Sets the stream size (4096) at and above which a stream leaves the mini-stream for standard
 * sectors.
 */
export const MSG_MINI_STREAM_CUTOFF = 0x1000

/**
 * Locates the root directory sector's start within the CFB header (`0x30`).
 */
export const MSG_HEADER_PROPERTY_START_OFFSET = 0x30

/**
 * Locates the DIFAT's first 109 FAT sector entries within the CFB header (`0x4c`).
 */
export const MSG_HEADER_BAT_START_OFFSET = 0x4c

/**
 * Locates the total FAT sector count within the CFB header (`0x2c`).
 */
export const MSG_HEADER_BAT_COUNT_OFFSET = 0x2c

/**
 * Locates the mini-FAT's first sector within the CFB header (`0x3c`).
 */
export const MSG_HEADER_SBAT_START_OFFSET = 0x3c

/**
 * Locates the mini-FAT sector count within the CFB header (`0x40`).
 */
export const MSG_HEADER_SBAT_COUNT_OFFSET = 0x40

/**
 * Locates the first DIFAT (XBAT) sector within the CFB header (`0x44`).
 */
export const MSG_HEADER_XBAT_START_OFFSET = 0x44

/**
 * Locates the DIFAT (XBAT) sector count within the CFB header (`0x48`).
 */
export const MSG_HEADER_XBAT_COUNT_OFFSET = 0x48

/**
 * Names the directory-entry sentinel standing for no such property in the previous, next, and
 * child index fields (`-1`).
 */
export const MSG_PROP_NO_INDEX = -1

/**
 * Caps the recursion depth of the directory-tree traversal, guarding against a cyclic or malformed
 * property chain (`64`).
 *
 * @remarks
 * The reached-entry guard bounds the entries the walk visits; this caps the depth of the recursion
 * itself.
 */
export const MSG_MAX_HIERARCHY_DEPTH = 64

/**
 * Caps the bytes the standalone burns of one `.msg` construction write, each stream's length plus
 * one directory record per entry, as a multiple of the input's byte length (`64`).
 *
 * @remarks
 * An input that only nests is never refused: each entry is written once per embedding level, and
 * an embedding takes two directory levels, so {@link MSG_MAX_HIERARCHY_DEPTH} admits at most half
 * this many writes of any entry. Every embedded message's burn also copies the root's
 * named-property storage, and the cap refuses the volume those copies grow to.
 */
export const MSG_MAX_BURN_FACTOR = MSG_MAX_HIERARCHY_DEPTH

/**
 * Holds the fixed size in bytes (128) of one CFB directory entry, read by the parse path and
 * written by every burn.
 */
export const MSG_DIRECTORY_ENTRY_SIZE = 0x0080

/**
 * Locates the entry name's UTF-16 byte length within a directory entry (`0x40`).
 */
export const MSG_PROP_NAME_SIZE_OFFSET = 0x40

/**
 * Locates the object-category byte within a directory entry, mirroring the
 * Compound File Binary object type field (`0x42`).
 */
export const MSG_PROP_CATEGORY_OFFSET = 0x42

/**
 * Locates the red-black tree's previous sibling index within a directory entry (`0x44`).
 */
export const MSG_PROP_PREVIOUS_PROPERTY_OFFSET = 0x44

/**
 * Locates the red-black tree's next sibling index within a directory entry (`0x48`).
 */
export const MSG_PROP_NEXT_PROPERTY_OFFSET = 0x48

/**
 * Locates the first child storage index within a directory entry (`0x4c`).
 */
export const MSG_PROP_CHILD_PROPERTY_OFFSET = 0x4c

/**
 * Locates the entry's starting sector of stream data within a directory entry (`0x74`).
 */
export const MSG_PROP_START_BLOCK_OFFSET = 0x74

/**
 * Locates the stream byte length within a directory entry (`0x78`).
 */
export const MSG_PROP_SIZE_OFFSET = 0x78

/**
 * Names the directory-entry category byte for an unallocated (free) slot (`0`).
 */
export const MSG_CATEGORY_UNALLOCATED = 0

/**
 * Names the directory-entry category byte for a storage (folder-like) entry (`1`).
 */
export const MSG_CATEGORY_DIRECTORY = 1

/**
 * Names the directory-entry category byte for a stream (document) entry (`2`).
 */
export const MSG_CATEGORY_DOCUMENT = 2

/**
 * Names the directory-entry category byte for the single root storage entry (`5`).
 */
export const MSG_CATEGORY_ROOT = 5

/**
 * Holds the storage name prefix for an attachment entry (`'__attach_version1.0'`).
 */
export const MSG_PREFIX_ATTACHMENT = '__attach_version1.0'

/**
 * Holds the storage name prefix for a recipient entry (`'__recip_version1.0'`).
 */
export const MSG_PREFIX_RECIPIENT = '__recip_version1.0'

/**
 * Holds the stream name prefix for a MAPI property document (substg) entry (`'__substg1.'`).
 */
export const MSG_PREFIX_DOCUMENT = '__substg1.'

/**
 * Holds the storage name of the named-property mapping table (`'__nameid_version1.0'`).
 */
export const MSG_PREFIX_NAMEID = '__nameid_version1.0'

/**
 * Maps a MAPI property tag's hex to its short field name, for example `subject`.
 */
export const MSG_FIELD_NAMES: Readonly<Record<string, string>> = Object.freeze({
	// email specific
	'001a': 'messageClass',
	'0037': 'subject',
	'0039': 'clientSubmitTime',
	'0070': 'conversationTopic',
	'007d': 'headers',
	'0c15': 'role',
	'0c1a': 'senderName',
	'0c1e': 'senderAddressType',
	'0c1f': 'senderEmail',
	'0e06': 'messageDeliveryTime',
	'0e07': 'messageFlags',
	'0e1d': 'normalizedSubject',
	'1000': 'body',
	'1009': 'compressedRTF',
	'1035': 'messageId',
	// recipient specific
	'3001': 'name',
	'3002': 'addressType',
	'3003': 'email',
	// shared (msg + attachment)
	'3007': 'creationTime',
	'3008': 'lastModificationTime',
	// attachment specific
	'3703': 'extension',
	'3704': 'fileNameShort',
	'3705': 'attachMethod',
	'3707': 'fileName',
	'3712': 'contentId',
	'370e': 'mimeType',
	// recipient / msg
	'39fe': 'smtpAddress',
	// msg metadata
	'3fd9': 'preview',
	'3fde': 'internetCodepage',
	'3ff1': 'messageLocaleId',
	'3ffa': 'lastModifierName',
	'3ffd': 'messageCodepage',
	'5d01': 'senderSMTPAddress',
	'5d02': 'sentRepresentingSMTPAddress',
	'5d0a': 'creatorSMTPAddress',
	'5d0b': 'lastModifierSMTPAddress',
	'7ffe': 'attachmentHidden',
	// contact specific
	'3a05': 'generation',
	'3a06': 'givenName',
	'3a08': 'businessPhone',
	'3a09': 'homePhone',
	'3a0d': 'location',
	'3a11': 'surname',
	'3a15': 'postalAddress',
	'3a16': 'companyName',
	'3a17': 'jobTitle',
	'3a18': 'departmentName',
	'3a1c': 'mobilePhone',
	'3a24': 'businessFax',
	'3a26': 'country',
	'3a27': 'homeAddressCity',
	'3a28': 'stateOrProvince',
	'3a29': 'streetAddress',
	'3a2a': 'postalCode',
	'3a44': 'middleName',
	'3a45': 'namePrefix',
	'3a51': 'businessHomePage',
})

/**
 * Names the property tag of `PidTagMessageCodepage` (`0x3FFD0003`, `PT_LONG`), which a standalone
 * burn of an embedded message appends with the codepage it inherits.
 */
export const MSG_TAG_MESSAGE_CODEPAGE = 0x3ffd0003

/**
 * Names the flags of a property entry the burn appends: readable and writable (`0x06`), per
 * MS-OXMSG § 2.4.2.1.
 */
export const MSG_PROPERTY_FLAGS = 0x06

/**
 * Maps a compound tag's full 8-character hex to its fully-qualified field name.
 */
export const MSG_FIELD_FULL_NAMES: Readonly<Record<string, string>> = Object.freeze({
	'1013001f': 'bodyHTML',
	'10130102': 'html',
})

/**
 * Maps a MAPI property type tag's hex to its `MSGFieldType` decode tag.
 */
export const MSG_FIELD_TYPES: Readonly<Record<string, MSGFieldType>> = Object.freeze({
	'001e': 'string',
	'001f': 'unicode',
	'0040': 'time',
	'0102': 'binary',
	'0003': 'integer',
	'000b': 'boolean',
})

/**
 * Identifies the MAPI tag naming an attachment's binary data stream (`'3701'`).
 */
export const MSG_FIELD_CLASS_ATTACHMENT_DATA = '3701'

/**
 * Names the MAPI type tag of an attachment's object storage, which holds an embedded `.msg` when
 * the attachment's `PidTagAttachMethod` reads `afEmbeddedMessage` (`'000d'`).
 */
export const MSG_FIELD_DIR_TYPE_INNER_MSG = '000d'

/**
 * Names the MAPI recipient-type value mapping to `MSGRecipientRole` `'to'` (`1`).
 */
export const MSG_MAPI_RECIPIENT_TO = 1

/**
 * Names the MAPI recipient-type value mapping to `MSGRecipientRole` `'cc'` (`2`).
 */
export const MSG_MAPI_RECIPIENT_CC = 2

/**
 * Names the MAPI recipient-type value mapping to `MSGRecipientRole` `'bcc'` (`3`).
 */
export const MSG_MAPI_RECIPIENT_BCC = 3

/**
 * Maps a named-property set GUID to its long-ID-to-field-name table.
 *
 * @remarks
 * Covers the well-known MAPI named property sets, keying each set's property long IDs to the
 * corresponding `MSGFieldData` field names.
 */
export const MSG_PIDLIDS: Readonly<Record<string, Readonly<Record<number, string>>>> =
	Object.freeze({
		// PSETID_Common
		'00062008-0000-0000-c000-000000000046': Object.freeze({
			0x00008524: 'votingResponse',
			0x00008580: 'internetAccountName',
		}),
		// PSETID_Appointment
		'00062002-0000-0000-c000-000000000046': Object.freeze({
			0x0000820d: 'appointmentStart',
			0x0000820e: 'appointmentEnd',
			0x00008208: 'appointmentLocation',
			0x00008234: 'timeZoneDescription',
			0x00008235: 'clipStart',
			0x00008236: 'clipEnd',
		}),
		// PSETID_Address
		'00062004-0000-0000-c000-000000000046': Object.freeze({
			0x00008005: 'fileUnder',
			0x00008010: 'departmentName',
			0x0000801b: 'workAddress',
			0x0000802b: 'contactWebPage',
			0x0000802c: 'yomiFirstName',
			0x0000802d: 'yomiLastName',
			0x0000802e: 'yomiCompanyName',
			0x00008045: 'workAddressStreet',
			0x00008046: 'workAddressCity',
			0x00008047: 'workAddressState',
			0x00008048: 'workAddressPostalCode',
			0x00008049: 'workAddressCountry',
			0x00008062: 'instantMessagingAddress',
			0x00008080: 'primaryEmailDisplayName',
			0x00008083: 'primaryEmailAddress',
			0x00008084: 'primaryEmailOriginalDisplayName',
			0x000080b2: 'fax1AddressType',
			0x000080b3: 'fax1EmailAddress',
			0x000080b4: 'fax1OriginalDisplayName',
			0x000080c2: 'fax2AddressType',
			0x000080c3: 'fax2EmailAddress',
			0x000080c4: 'fax2OriginalDisplayName',
			0x000080d2: 'fax3AddressType',
			0x000080d3: 'fax3EmailAddress',
			0x000080d4: 'fax3OriginalDisplayName',
			0x000080db: 'workAddressCountryCode',
			0x000080dd: 'addressCountryCode',
		}),
		// PSETID_Meeting
		'6ed8da90-450b-101b-98da-00aa003f1305': Object.freeze({
			0x00000003: 'globalAppointmentId',
			0x00000028: 'appointmentOldLocation',
		}),
	})

/**
 * Holds the host's non-fatal UTF-16LE decoder, which `readUTF16String` delegates to.
 *
 * @remarks
 * An unpaired surrogate decodes as U+FFFD, and `ignoreBOM` keeps a leading FF FE as U+FEFF where
 * the default strips it. A call without the `stream` option starts from a fresh state, so one
 * decode leaves nothing behind for the next.
 */
export const UTF16LE_DECODER = new TextDecoder('utf-16le', { ignoreBOM: true })

// === RTF and Codepages

/**
 * Maps a Windows codepage number to the WHATWG Encoding Standard label `resolveCodepage` decodes
 * it under, such as `1251` to `'windows-1251'`.
 *
 * @remarks
 * Covers the codepages a `PidTagMessageCodepage` or `PidTagInternetCodepage` value or an RTF
 * `\ansicpg` or `\fcharset` names: the Windows ANSI codepages, the East Asian codepages, UTF-8,
 * UTF-16, the KOI8 codepages, and the defined ISO-8859 parts. ISO-2022-KR (`50225`) maps to the label the Encoding Standard reserves
 * for it, which no host decodes, so `resolveCodepage` answers `windows-1252` for it.
 */
export const MSG_CODEPAGES: Readonly<Record<number, string>> = Object.freeze({
	874: 'windows-874',
	932: 'shift_jis',
	936: 'gbk',
	949: 'euc-kr',
	950: 'big5',
	1200: 'utf-16le',
	1201: 'utf-16be',
	1250: 'windows-1250',
	1251: 'windows-1251',
	1252: 'windows-1252',
	1253: 'windows-1253',
	1254: 'windows-1254',
	1255: 'windows-1255',
	1256: 'windows-1256',
	1257: 'windows-1257',
	1258: 'windows-1258',
	10000: 'macintosh',
	20127: 'us-ascii',
	20866: 'koi8-r',
	21866: 'koi8-u',
	28591: 'iso-8859-1',
	28592: 'iso-8859-2',
	28593: 'iso-8859-3',
	28594: 'iso-8859-4',
	28595: 'iso-8859-5',
	28596: 'iso-8859-6',
	28597: 'iso-8859-7',
	28598: 'iso-8859-8',
	28599: 'iso-8859-9',
	28600: 'iso-8859-10',
	28601: 'iso-8859-11',
	28603: 'iso-8859-13',
	28604: 'iso-8859-14',
	28605: 'iso-8859-15',
	50220: 'iso-2022-jp',
	50221: 'iso-2022-jp',
	50222: 'iso-2022-jp',
	50225: 'iso-2022-kr',
	51932: 'euc-jp',
	54936: 'gb18030',
	65001: 'utf-8',
})

/**
 * Holds the 207-character string MS-OXRTFCP § 2.1.2.1 preloads into the 4096-byte dictionary
 * that `decompressRTF` reads references from.
 */
export const RTF_DICTIONARY: string =
	'{\\rtf1\\ansi\\mac\\deff0\\deftab720{\\fonttbl;}{\\f0\\fnil \\froman \\fswiss \\fmodern \\fscript \\fdecor MS Sans SerifSymbolArialTimes New RomanCourier{\\colortbl\\red0\\green0\\blue0\r\n\\par \\pard\\plain\\f0\\fs20\\b\\i\\u\\tab\\tx'

/**
 * Holds the reflected CRC-32 table (polynomial `0xEDB88320`) `decompressRTF` checks a compressed
 * RTF body's content against, as MS-OXRTFCP § 2.1.3.2 computes it.
 *
 * @remarks
 * A frozen number array rather than a typed array, because `Object.freeze` refuses a typed array
 * with elements.
 */
export const RTF_CRC_TABLE: readonly number[] = Object.freeze(
	Array.from({ length: 256 }, (_, index) =>
		Array.from({ length: 8 }).reduce<number>(
			(value) => (value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1),
			index,
		),
	),
)

/**
 * Names the `COMPTYPE` of a compressed RTF body, `LZFu` read as a little-endian 32-bit integer
 * (`0x75465A4C`), per MS-OXRTFCP § 2.2.2.1.
 */
export const RTF_COMPRESSED_MAGIC = 0x75465a4c

/**
 * Names the `COMPTYPE` of an uncompressed RTF body, `MELA` read as a little-endian 32-bit integer
 * (`0x414C454D`), per MS-OXRTFCP § 2.2.2.1.
 */
export const RTF_UNCOMPRESSED_MAGIC = 0x414c454d

/**
 * Caps the RTF group nesting depth `extractRTFHTML` accepts (1024).
 *
 * @remarks
 * A document that opens a group past this depth reads as malformed, and `extractRTFHTML` answers
 * `undefined` for it.
 */
export const RTF_MAX_DEPTH = 1024

/**
 * Caps the RTF byte length `extractRTFHTML` reads and `decompressRTF` writes (67108864).
 *
 * @remarks
 * An RTF body past this length reads as malformed, and both functions answer `undefined` for it.
 * The cap sits under {@link HOST_MAX_STRING_LENGTH}, and the decimal digits of
 * 16777216 distinct font numbers alone pass it, so a font table stays under the entries a host
 * `Map` holds.
 */
export const RTF_MAX_BYTES = 67_108_864

// === MSGBurner

/**
 * Holds the number of 32-bit FAT and DIFAT entries one standard sector carries (128).
 */
export const MSG_BURNER_INTS_PER_SECTOR = MSG_SECTOR_SIZE / 4

/**
 * Caps the DIFAT entries stored directly in the CFB header (109).
 */
export const MSG_BURNER_DIFAT_HEADER_SLOTS = 109

/**
 * Marks a sector as itself part of the FAT (-3).
 */
export const MSG_BURNER_FAT_SECTOR_MARKER = -3

/**
 * Marks a sector as part of the DIFAT (-4).
 */
export const MSG_BURNER_DIFAT_SECTOR_MARKER = -4

/**
 * Caps the UTF-16 code units a written CFB directory entry name may hold (31).
 *
 * @remarks
 * The fixed 64-byte name field holds 32 UTF-16 units including the NUL terminator, so the name
 * itself is capped at 31 units.
 */
export const MSG_BURNER_NAME_MAX = 31

/**
 * Holds the 16-byte CLSID `burnCFB` writes for a compound file's root storage entry.
 *
 * @remarks
 * The bytes are `0B 0D 02 00 00 00 00 00 C0 00 00 00 00 00 00 46`.
 */
export const MSG_BURNER_ROOT_CLSID: readonly number[] = Object.freeze([
	0x0b, 0x0d, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46,
])

// === EmailParser

/**
 * Lists the file-name extensions sniffed as the `'eml'` `EmailFormat`, the RFC 2822 / MIME
 * email files.
 */
export const EML_EXTENSIONS: readonly string[] = Object.freeze(['.eml'])

/**
 * Lists the file-name extensions sniffed as the `'msg'` `EmailFormat`, the Outlook binary
 * email files.
 */
export const MSG_EXTENSIONS: readonly string[] = Object.freeze(['.msg'])

/**
 * Lists the MIME types sniffed as the `'eml'` `EmailFormat`, the RFC 2822 / MIME email files.
 */
export const EML_MIME_TYPES: readonly string[] = Object.freeze(['message/rfc822'])

/**
 * Lists the MIME types sniffed as the `'msg'` `EmailFormat`, the Outlook binary email files.
 */
export const MSG_MIME_TYPES: readonly string[] = Object.freeze(['application/vnd.ms-outlook'])

/**
 * Names the charset a byte run that is not strict UTF-8 decodes in when no usable label names
 * one (`'windows-1252'`).
 *
 * @remarks
 * `inferCharset` answers it for a MIME header block or body with no charset or a refused one.
 * `resolveCodepage` answers it for an absent, unmapped, or unsupported codepage, and a
 * `PT_STRING8` MSG property decodes in it when neither `MSGOptions.encoding` nor the
 * `PidTagMessageCodepage` of its storage or of a storage that holds it names a label. The WHATWG
 * Encoding Standard maps `iso-8859-1`, `latin1`, and `us-ascii` to this label.
 */
export const FALLBACK_CHARSET = 'windows-1252'

/**
 * Names the file name an attachment falls back to when its source names none: an `.eml` part with
 * no `filename` or `name` parameter and no subject of an enclosed message, and an embedded `.msg`
 * with no file name, subject, or display name (`'attachment'`).
 */
export const FALLBACK_ATTACHMENT_NAME = 'attachment'

/**
 * Lists the lowercase header names whose value `extractMIMEHeaders` reads as a value and a
 * parameter list (RFC 2045 § 5.1, RFC 2183): `content-type` and `content-disposition`.
 *
 * @remarks
 * Every other header keeps its whole value, so a `;` in a `Subject` stays in the subject.
 */
export const MIME_PARAMETER_HEADERS: readonly string[] = Object.freeze([
	'content-type',
	'content-disposition',
])

/**
 * Lists the lowercase parameter names whose plain value `extractMIMEHeader` reads through
 * `decodeMIMEWords`: `name` and `filename`.
 *
 * @remarks
 * RFC 2047 § 5 admits no encoded word in a parameter, but common mail software writes one in a
 * file name. Every other parameter, `boundary` and `charset` included, keeps its literal value.
 */
export const MIME_WORD_PARAMETERS: readonly string[] = Object.freeze(['name', 'filename'])

/**
 * Maps each byte to its value in the Base64 alphabet (RFC 2045 § 6.8) as the character code at
 * that byte's index: 0 to 63 for an alphabet byte, and 64 for every other byte.
 *
 * @remarks
 * A string holds the table because no caller can change a string.
 */
export const MIME_BASE64_VALUES = Array.from({ length: 256 }, (_, byte) => {
	const value = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.indexOf(
		String.fromCharCode(byte),
	)
	return String.fromCharCode(value === -1 ? 64 : value)
}).join('')

/**
 * Lists the lowercase MIME types of a part that encloses one whole message, which
 * `parseMIMEPart` parses as the part's one child: `message/rfc822` and `message/global`.
 *
 * @remarks
 * `message/rfc822` follows RFC 2046 § 5.2.1 and `message/global` follows RFC 6532 § 3.5, which
 * admits a `base64` or `quoted-printable` body. `message/partial` and `message/external-body`
 * enclose no whole message, so they stay out of the list.
 */
export const MIME_ENCLOSED_TYPES: readonly string[] = Object.freeze([
	'message/rfc822',
	'message/global',
])

/**
 * Maps a common MIME type to the file extension `inferExtension` gives it during file extraction.
 */
export const MIME_EXTENSIONS: ReadonlyMap<string, string> = new Map([
	['image/jpeg', '.jpg'],
	['image/jpg', '.jpg'],
	['image/png', '.png'],
	['image/gif', '.gif'],
	['image/webp', '.webp'],
	['application/pdf', '.pdf'],
	['text/plain', '.txt'],
	['text/csv', '.csv'],
	['text/html', '.html'],
	['application/json', '.json'],
	['application/zip', '.zip'],
	['application/vnd.ms-excel', '.xls'],
	['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
	['application/msword', '.doc'],
	['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
	['application/vnd.ms-powerpoint', '.ppt'],
	['application/vnd.openxmlformats-officedocument.presentationml.presentation', '.pptx'],
	['message/rfc822', '.eml'],
	['application/vnd.ms-outlook', '.msg'],
])

/**
 * Caps the nesting depth `parseMIMEPart` accepts, counting each multipart level and each enclosed
 * message level (50).
 *
 * @remarks
 * Guards against a pathological or malformed MIME tree driving unbounded recursion.
 */
export const MIME_MAX_DEPTH = 50

/**
 * Holds the longest string V8 builds (536870888 code units), the shortest such limit among the
 * hosts msg supports.
 *
 * @remarks
 * `decodeText` refuses at least this many bytes, before the host decoder runs, because one byte
 * can decode to one code unit and the host's single-byte decoders build one code unit fewer. The
 * UTF-16 labels and `readUTF16String` refuse from the lower {@link HOST_MAX_UTF16_BYTES}.
 */
export const HOST_MAX_STRING_LENGTH = 536_870_888

/**
 * Holds the byte length from which the host's UTF-16 decoder refuses its input (268435456 bytes,
 * 134217728 code units), a host limit under {@link HOST_MAX_STRING_LENGTH}.
 *
 * @remarks
 * Read on Node 22.23.4, where the `utf-16le` and `utf-16be` decoders throw a `TypeError` for an
 * input of this many bytes or more and decode one code unit fewer. `readUTF16String`, and
 * `decodeText` under a UTF-16 label, refuse at least this many bytes before the host decoder runs.
 */
export const HOST_MAX_UTF16_BYTES = 268_435_456

/**
 * Caps the byte length `parseMIMEPart` accepts at {@link HOST_MAX_STRING_LENGTH} (536870888).
 *
 * @remarks
 * Every string the `.eml` parse decodes is no longer than the bytes it reads, so an input within
 * the cap never meets the host's string length limit.
 */
export const EML_MAX_BYTES = HOST_MAX_STRING_LENGTH

/**
 * Caps the byte length of a part's header block `parseMIMEPart` accepts, the bytes before the
 * part's first empty line, and the code units of the header text each header helper reads
 * (16777216).
 *
 * @remarks
 * A part with no empty line is all header block. The header readers build one entry per field,
 * parameter, section, line, and encoded-word byte of a block, and a block within the cap keeps
 * each of them under the host's collection and array limits. `scanSeparators`, `removeComments`,
 * `unquoteText`, `extractMIMEHeader`, `extractMIMEHeaders`, `decodeMIMEWords`, and
 * `extractAddresses` refuse text past the cap with code `RANGE`, so a direct call meets the same
 * bound as a parsed block.
 */
export const MIME_MAX_HEADER_BYTES = 16_777_216

// === HTML Projection

/**
 * Caps the UTF-16 code units of the body `messageToHTML` hands to `@orkestrel/html` (4194304).
 *
 * @remarks
 * The `html` body, or the `text` body when the `html` body is empty, past this length is refused
 * with code `RANGE` before `@orkestrel/html` runs. The figure is the Q25 ruling's fallback, taken
 * because the step from this figure to the primary figure, 4 times it, read over its bar on
 * `@orkestrel/html` 0.0.22.
 */
export const HTML_MAX_LENGTH = 4_194_304

/**
 * Caps the `<` characters of the `html` body `messageToHTML` hands to `@orkestrel/html` (262144).
 *
 * @remarks
 * Every element, comment, and doctype opens with one `<`, so the count bounds the containers
 * `@orkestrel/html` 0.0.22 holds per pass. The figure is the Q25 ruling's fallback, taken because
 * the step from this figure to the primary figure, 4 times it, read over its bar on that release.
 */
export const HTML_MAX_OPENERS = 262_144
