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
 * The sibling-chain and visited-set guards already bound each level; this caps the depth of the
 * recursion itself.
 */
export const MSG_MAX_HIERARCHY_DEPTH = 64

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
 * Names the MAPI type tag identifying an embedded `.msg` attachment storage (`'000d'`).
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
 * `inferCharset` answers it for a MIME header block or body with no charset or a refused one,
 * and a `PT_STRING8` MSG property decodes in it when `MSGOptions.encoding` is absent. The
 * WHATWG Encoding Standard maps `iso-8859-1`, `latin1`, and `us-ascii` to this label.
 */
export const FALLBACK_CHARSET = 'windows-1252'

/**
 * Names the file name `extractMessage` falls back to for an attachment part with no `filename`
 * or `name` parameter and no subject of an enclosed message (`'attachment'`).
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
 * Caps the multipart nesting depth `parseMIMEPart` accepts (50).
 *
 * @remarks
 * Guards against a pathological or malformed MIME tree driving unbounded recursion.
 */
export const MIME_MAX_DEPTH = 50
