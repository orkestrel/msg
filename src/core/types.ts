// === MSGError

/**
 * Names a machine-readable classification for an {@link MSGError}.
 *
 * @remarks
 * - `UNSUPPORTED` — the input is not a recognized MSG/EML format
 * - `MALFORMED` — the input claims a recognized format but is structurally invalid
 * - `CYCLE` — a sector chain revisits a sector or names more sectors than the file has, a storage's sibling tree names one entry twice, the directory tree reaches an entry twice, or a directory or MIME structure nests past its depth bound
 * - `RANGE` — a computed offset, length, index, or burn volume falls outside the valid bounds, a message body holds more code units or `<` characters than the HTML projection reads, or the input's buffer is detached or resized below the input's span
 * - `BURN` — the CFB binary writer could not reconstitute the entry list
 */
export type MSGErrorCode = 'UNSUPPORTED' | 'MALFORMED' | 'CYCLE' | 'RANGE' | 'BURN'

// === MSGReader

/**
 * Names a MAPI property data type tag.
 */
export type MSGFieldType = 'string' | 'unicode' | 'binary' | 'time' | 'integer' | 'boolean'

/**
 * Names a recipient role in a message.
 */
export type MSGRecipientRole = 'to' | 'cc' | 'bcc'

/**
 * Represents a CFB directory entry describing a storage or stream in the compound file.
 *
 * @remarks
 * Projects fields from Microsoft `[MS-CFB]` §2.6.1 (`Compound File Directory Entry`):
 * - `category` — the entry's object-category byte, mirroring the `[MS-CFB]`
 *   `Object Type` field at directory-entry offset `0x42`; compare it against
 *   `MSG_CATEGORY_ROOT`, `MSG_CATEGORY_DIRECTORY`, `MSG_CATEGORY_DOCUMENT`,
 *   and `MSG_CATEGORY_UNALLOCATED`
 * - `name` — decoded directory entry name
 * - `previous` — mirrors `[MS-CFB]` `Left Sibling ID` (`0x44`)
 * - `next` — mirrors `[MS-CFB]` `Right Sibling ID` (`0x48`)
 * - `child` — mirrors `[MS-CFB]` `Child ID` (`0x4c`)
 * - `start` — mirrors `[MS-CFB]` `Starting Sector Location` (`0x74`)
 * - `size` — the low 32 bits of `[MS-CFB]` `Stream Size` (`0x78`), read unsigned; the high 32 bits are ignored, as `[MS-CFB]` §2.6.1 recommends for a version 3 file
 * - `children` — resolved child directory entry indices
 */
export interface MSGDirectoryEntry {
	readonly category: number
	readonly name: string
	readonly previous: number
	readonly next: number
	readonly child: number
	readonly start: number
	readonly size: number
	readonly children?: readonly number[]
}

/**
 * Represents an internal accumulator for MSG field extraction whose members are all readonly.
 * The extraction path builds one accumulator for each storage from that storage's decoded
 * properties, then narrows it member by member to {@link MSGFieldData} at the public boundary,
 * which drops every property `MSGFieldData` does not declare, such as `attachMethod`.
 */
export interface MSGFieldAccumulator {
	readonly category: 'msg' | 'attachment' | 'recipient'
	readonly attachments?: readonly MSGFieldAccumulator[]
	readonly recipients?: readonly MSGFieldAccumulator[]
	readonly embedded?: true
	readonly nested?: MSGFieldAccumulator
	readonly entry?: number
	readonly length?: number
	readonly folder?: number
	readonly [key: string]: unknown
}

/**
 * Represents a resolved named property entry from the `__nameid_version1.0` storage.
 *
 * @remarks
 * Projects fields from Microsoft `[MS-OXMSG]` §2.2.3.1.2 (`Entry Stream`):
 * - `named` — `true` when the entry uses a string name (`Name/id` bit set); `false` for a numerical
 *   long ID. The reader records numerical entries alone, so every recorded entry reads `false`
 * - `name` — a string property name; the reader records no string-named entry, so no recorded
 *   entry carries one
 * - `set` — property set GUID from the GUID stream (`GuidIndex`)
 * - `lid` — numerical property long ID (`NameIdentifier`)
 */
export interface MSGNameIdEntry {
	readonly named: boolean
	readonly name?: string
	readonly set?: string
	readonly lid?: number
}

/**
 * Describes one CFB entry for {@link burnCFB}, the compound-file binary writer. Entries form a
 * flat list whose root storage sits at index 0, each entry's children reachable through its
 * `children` indices.
 *
 * @remarks
 * - `category` — the entry's object-category byte, written to the `[MS-CFB]` §2.6.1
 *   `Object Type` field at directory-entry offset `0x42`; supply
 *   `MSG_CATEGORY_ROOT`, `MSG_CATEGORY_DIRECTORY`, or `MSG_CATEGORY_DOCUMENT`
 * - `provider` — optional callback supplying stream bytes for document entries
 */
export interface MSGBurnerEntry {
	readonly name: string
	readonly category: number
	readonly length: number
	readonly provider?: () => Uint8Array
	readonly children?: readonly number[]
}

/**
 * Represents an internal lite entry with tree metadata used during CFB burn.
 * Tracks red-black coloring and sector allocation alongside
 * the source MSGBurnerEntry.
 */
export interface MSGBurnerLiteEntry {
	readonly entry: MSGBurnerEntry
	readonly left: number
	readonly right: number
	readonly child: number
	readonly sector: number
	readonly mini: boolean
	readonly red: boolean
}

/**
 * Holds the field data parsed out of one MSG entity — the root message, an attachment, or a
 * recipient — across its email, recipient, attachment, contact, and appointment fields. An
 * attachment's `PidTagAttachMethod` sets `embedded` and has no member of its own.
 *
 * @remarks
 * Property members such as `senderName` (`PidTagSenderName`), `senderAddressType`
 * (`PidTagSenderAddressType`), `addressType` (`PidTagAddressType`), `attachmentHidden`
 * (`PidTagAttachmentHidden`), and `appointmentStart` (`PidLidAppointmentStartWhole`) transliterate
 * Microsoft `[MS-OXPROPS]` and `[MS-OXMSG]` property names in camelCase. Structural projection
 * members:
 * - `category` — discriminator: `'msg'`, `'attachment'`, or `'recipient'`
 * - `subject` — message subject (`[MS-OXPROPS]` `PidTagSubject`)
 * - `senderName` — display name of the sender (`[MS-OXPROPS]` `PidTagSenderName`)
 * - `senderEmail` — email address of the sender (`[MS-OXPROPS]` `PidTagSenderEmailAddress`)
 * - `body` — plain text body (`[MS-OXPROPS]` `PidTagBody`)
 * - `headers` — transport message headers (`[MS-OXPROPS]` `PidTagTransportMessageHeaders`)
 * - `bodyHTML` — HTML body as string (`[MS-OXPROPS]` `PidTagHtml`)
 * - `html` — HTML body as binary (`[MS-OXPROPS]` `PidTagHtml`)
 * - `compressedRTF` — compressed RTF body (`[MS-OXPROPS]` `PidTagRtfCompressed`)
 * - `attachments` — child attachment field entries
 * - `recipients` — child recipient field entries
 * - `embedded` — `true` when the attachment embeds a message: it holds the `[MS-OXMSG]`
 *   `0x3701000D` storage and its `PidTagAttachMethod` reads `afEmbeddedMessage` (5)
 * - `nested` — parsed fields of the embedded `.msg`
 * - `entry` — internal `[MS-CFB]` directory entry index of the attachment's data stream (for
 *   attachment binary access)
 * - `length` — attachment binary length
 * - `folder` — internal `[MS-CFB]` directory index of the attachment's `0x3701000D` storage,
 *   present whether or not the storage embeds a message
 * - `role` — recipient role projected from `[MS-OXPROPS]` `PidTagRecipientType`: `'to'`, `'cc'`, or `'bcc'`
 */
export interface MSGFieldData {
	readonly category: 'msg' | 'attachment' | 'recipient'
	// email properties
	readonly subject?: string
	readonly senderName?: string
	readonly senderEmail?: string
	readonly senderAddressType?: string
	readonly senderSMTPAddress?: string
	readonly sentRepresentingSMTPAddress?: string
	readonly body?: string
	readonly headers?: string
	readonly bodyHTML?: string
	readonly html?: Uint8Array
	readonly compressedRTF?: Uint8Array
	readonly messageClass?: string
	readonly messageFlags?: number
	readonly messageId?: string
	readonly internetCodepage?: number
	readonly messageCodepage?: number
	readonly messageLocaleId?: number
	readonly clientSubmitTime?: string
	readonly messageDeliveryTime?: string
	readonly creationTime?: string
	readonly lastModificationTime?: string
	readonly lastModifierName?: string
	readonly creatorSMTPAddress?: string
	readonly lastModifierSMTPAddress?: string
	readonly preview?: string
	readonly conversationTopic?: string
	readonly normalizedSubject?: string
	// recipient properties
	readonly name?: string
	readonly email?: string
	readonly addressType?: string
	readonly smtpAddress?: string
	readonly role?: MSGRecipientRole
	// attachment properties
	readonly extension?: string
	readonly fileNameShort?: string
	readonly fileName?: string
	readonly contentId?: string
	readonly attachmentHidden?: boolean
	readonly mimeType?: string
	readonly length?: number
	readonly entry?: number
	readonly folder?: number
	readonly embedded?: true
	readonly nested?: MSGFieldData
	readonly attachments?: readonly MSGFieldData[]
	readonly recipients?: readonly MSGFieldData[]
	// contact properties
	readonly departmentName?: string
	readonly middleName?: string
	readonly generation?: string
	readonly surname?: string
	readonly givenName?: string
	readonly companyName?: string
	readonly jobTitle?: string
	readonly location?: string
	readonly postalAddress?: string
	readonly streetAddress?: string
	readonly postalCode?: string
	readonly country?: string
	readonly stateOrProvince?: string
	readonly homePhone?: string
	readonly mobilePhone?: string
	readonly businessPhone?: string
	readonly businessFax?: string
	readonly businessHomePage?: string
	readonly namePrefix?: string
	readonly homeAddressCity?: string
	// appointment / calendar properties
	readonly appointmentStart?: string
	readonly appointmentEnd?: string
	readonly clipStart?: string
	readonly clipEnd?: string
	readonly timeZoneDescription?: string
	readonly appointmentLocation?: string
	readonly appointmentOldLocation?: string
	readonly globalAppointmentId?: string
	// PidLid — common
	readonly votingResponse?: string
	readonly internetAccountName?: string
	// PidLid — address
	readonly yomiFirstName?: string
	readonly yomiLastName?: string
	readonly yomiCompanyName?: string
	readonly primaryEmailAddress?: string
	readonly primaryEmailDisplayName?: string
	readonly primaryEmailOriginalDisplayName?: string
	readonly fileUnder?: string
	readonly workAddressCity?: string
	readonly workAddressStreet?: string
	readonly workAddressState?: string
	readonly workAddressPostalCode?: string
	readonly workAddressCountry?: string
	readonly workAddressCountryCode?: string
	readonly addressCountryCode?: string
	readonly contactWebPage?: string
	readonly workAddress?: string
	readonly instantMessagingAddress?: string
	readonly fax1AddressType?: string
	readonly fax1EmailAddress?: string
	readonly fax1OriginalDisplayName?: string
	readonly fax2AddressType?: string
	readonly fax2EmailAddress?: string
	readonly fax2OriginalDisplayName?: string
	readonly fax3AddressType?: string
	readonly fax3EmailAddress?: string
	readonly fax3OriginalDisplayName?: string
}

/**
 * Holds extracted attachment content from an MSG file.
 *
 * @remarks
 * - `name` — the attachment file name
 * - `bytes` — the raw binary content
 */
export interface MSGAttachment {
	readonly name: string
	readonly bytes: Uint8Array
}

/**
 * Represents the parsed MSG source {@link extractMessageFromMSG} reads from: the field tree plus
 * indexed attachment access.
 *
 * @remarks
 * `MSG`'s constructor builds a separate adapter object that satisfies this
 * contract and hands it to `extractMessageFromMSG`, which accepts any other
 * value supplying the same call signatures. The `MSG` class itself does not
 * implement this interface.
 */
export interface MSGSourceInterface {
	/**
	 * Reads the parsed MAPI field tree {@link extractMessageFromMSG} projects into an
	 * {@link EmailMessage}.
	 *
	 * @returns The root message's field data
	 */
	parse(): MSGFieldData

	/**
	 * Reads attachment binary content by zero-based index, returning its `name` and `bytes`.
	 *
	 * @param index - Zero-based index into the parsed attachment list
	 * @returns File name and raw binary content
	 */
	attachment(index: number): MSGAttachment
}

// === EmailParser

/**
 * Names a supported email file format.
 */
export type EmailFormat = 'eml' | 'msg'

/**
 * Represents a parsed MIME header: its primary value and its parameter map.
 *
 * @remarks
 * - `value` — primary header value: the text before the first top-level semicolon for a header
 *   `MIME_PARAMETER_HEADERS` lists, and the whole trimmed value for every other header
 * - `params` — key-value parameter map, for example `charset` and `boundary`; empty for a header
 *   `MIME_PARAMETER_HEADERS` does not list
 */
export interface MIMEHeader {
	readonly value: string
	readonly params: ReadonlyMap<string, string>
}

/**
 * Represents a recursive MIME part tree node.
 *
 * @remarks
 * - `headers` — parsed header map keyed by lowercase name
 * - `body` — a view over the bytes `parseMIMEPart` received after the header block and its
 *   empty line, for every part, multipart containers included; no byte is rewritten
 * - `parts` — the multipart children in document order; for a part whose type
 *   `MIME_ENCLOSED_TYPES` lists, the enclosed message's root part alone, absent when its body
 *   decodes to no byte; empty for any other part
 */
export interface MIMEPart {
	readonly headers: ReadonlyMap<string, MIMEHeader>
	readonly body: Uint8Array
	readonly parts: readonly MIMEPart[]
}

/**
 * Represents one RFC 2046 § 5.1.1 delimiter line that `scanDelimiters` finds in a multipart body.
 *
 * @remarks
 * - `start` — offset of the line end before the delimiter, which belongs to the delimiter, or 0 for a delimiter at the body start
 * - `end` — offset after the delimiter line's own line end, or the body's length
 * - `final` — true for the close delimiter (`--boundary--`); false otherwise
 */
export interface MIMEDelimiter {
	readonly start: number
	readonly end: number
	readonly final: boolean
}

/**
 * Represents the state an open RTF group restores at its closing brace, linked to the state of the
 * group around it.
 *
 * @remarks
 * - `destination` — where the group's text goes: the body, the font table, an HTML tag, a skipped
 *   group, or a `\*` group whose destination word has yet to name its destination
 * - `hidden` — true while `\htmlrtf` hides the group's text; false otherwise
 * - `font` — the font number the group selects, or `undefined` when it selects none
 * - `uc` — mirrors the RTF `\ucN` control word: the count of fallback characters that follow each
 *   `\u` unit
 * - `parent` — the frame of the enclosing group, or `undefined` for the outermost group
 */
export interface RTFFrame {
	readonly destination: 'body' | 'fonts' | 'tag' | 'skip' | 'pending'
	readonly hidden: boolean
	readonly font: number | undefined
	readonly uc: number
	readonly parent: RTFFrame | undefined
}

/**
 * Represents an attachment extracted from an email message.
 *
 * @remarks
 * - `name` — attachment file name
 * - `mimeType` — MIME content type
 * - `bytes` — raw binary content, whose `length` is the attachment's byte size; `extractMessage`
 *   and `MSG` give each attachment a `Uint8Array` that fills its own `ArrayBuffer`, which no
 *   other attachment and no input shares, and `extractMessageFromMSG` passes on the bytes its
 *   source's `attachment` call returns
 * - `id` — the `Content-ID` without its comments, angle brackets, and surrounding whitespace, or
 *   `PidTagAttachContentId` without its angle brackets and surrounding whitespace, when the source
 *   names one
 */
export interface EmailAttachment {
	readonly name: string
	readonly mimeType: string
	readonly bytes: Uint8Array
	readonly id?: string
}

/**
 * Resolves an attachment an HTML body references through a `cid:` URL to the URL its image
 * reads, or to `undefined` to leave the image without a source.
 *
 * @remarks
 * `renderMessageHTML` calls the handler once for each referenced id that an attachment's `id`
 * matches, before the sanitize floor runs, so a returned URL still passes that floor: an
 * `http`, `https`, `mailto`, `tel`, or `blob` URL, or a relative one, survives, and a `data:`
 * or `javascript:` URL leaves the image without `src`. An error the handler throws reaches the
 * caller unchanged.
 *
 * @param attachment - The attachment whose `id` the body references
 * @returns The URL the image reads, or `undefined` for no source
 */
export type EmailSourceHandler = (attachment: EmailAttachment) => string | undefined

/**
 * Represents a structured email message extracted from a parsed file.
 *
 * @remarks
 * - `from` — sender address string
 * - `to` — recipient addresses
 * - `cc` — carbon copy addresses
 * - `subject` — decoded subject line
 * - `date` — delivery date or undefined when absent/malformed
 * - `text` — plain-text body (includes quoted reply chain)
 * - `html` — HTML body (includes quoted reply chain)
 * - `attachments` — decoded file attachments
 */
export interface EmailMessage {
	readonly from: string
	readonly to: readonly string[]
	readonly cc: readonly string[]
	readonly subject: string
	readonly date: Date | undefined
	readonly text: string
	readonly html: string
	readonly attachments: readonly EmailAttachment[]
}

/**
 * Represents a parsed email chain from a single file.
 *
 * @remarks
 * - `format` — detected file format ('eml' or 'msg')
 * - `messages` — extracted messages, the file's root message first, then, depth-first in document
 *   order, each message a part `MIME_ENCLOSED_TYPES` lists encloses for `.eml` input, and each
 *   message an attachment embeds (`PidTagAttachMethod` `afEmbeddedMessage`) for `.msg` input
 *
 * Each attachment owns its bytes, so the attachment bytes of a chain are bounded by a multiple of
 * the input's byte length: an `.eml` chain nested `n` levels holds at most `n + 1` times that
 * length, and an `.msg` construction refuses a burn volume past `MSG_MAX_BURN_FACTOR` times it.
 */
export interface EmailChain {
	readonly format: EmailFormat
	readonly messages: readonly EmailMessage[]
}

/**
 * Represents the raw email input handed to {@link createMSG} or `new MSG()`.
 *
 * @remarks
 * - `bytes` — raw file content
 * - `name` — optional file name, used to infer format when `mime` is absent
 * - `mime` — optional MIME type, used to infer format
 */
export interface EmailInput {
	readonly bytes: Uint8Array
	readonly name?: string
	readonly mime?: string
}

// === MSG

/**
 * Represents the raw input {@link createMSG} and `new MSG()` accept: binary MSG bytes, an
 * `ArrayBuffer` over them, or an {@link EmailInput} carrying a file-name or MIME hint.
 */
export type MSGInput = Uint8Array | ArrayBuffer | EmailInput

/**
 * Configures the creation of an {@link MSGInterface}.
 *
 * @remarks
 * - `encoding` — the WHATWG Encoding Standard label every non-Unicode (`PT_STRING8`) MSG property
 *   string decodes in, such as `'windows-1251'`. Default: each storage's own label, the one
 *   `resolveCodepage` gives for its `PidTagMessageCodepage`, else the label of the storage that
 *   holds it, else `'windows-1252'` at the root. A label the host's `TextDecoder` refuses throws
 *   {@link MSGError} `UNSUPPORTED` at construction. The option reaches neither a binary
 *   `PidTagHtml` body, which decodes in the label `resolveCodepage` gives for
 *   `PidTagInternetCodepage`, nor a MIME part body, which decodes in the charset its own
 *   `content-type` header names.
 */
export interface MSGOptions {
	readonly encoding?: string
}

/**
 * Exposes the public surface of a parsed MSG/EML file.
 *
 * @remarks
 * - `options` — configuration used to parse this instance
 * - `chain` — the parsed email chain (format available through `chain.format`)
 * - `fields` — MSG field data, or `undefined` when the parsed format is `'eml'`
 * - `attachment` — read attachment binary content by index
 * - `burn` — rebuild the parsed MSG as a standalone CFB/.msg binary
 *
 * `attachment` and `burn` read stream bytes from the input when called, so an overwrite of the
 * input after construction changes what they return, and a detached input is refused with
 * `RANGE`; `chain` holds its own bytes.
 */
export interface MSGInterface {
	readonly options: MSGOptions
	readonly chain: EmailChain
	readonly fields: MSGFieldData | undefined

	/**
	 * Reads attachment binary content by zero-based index, returning its `name` and `bytes`.
	 * Requires `'msg'` input: `'eml'` input carries no MAPI field tree, so every index throws —
	 * read an `.eml` file's attachments from `chain.messages[0].attachments` instead.
	 *
	 * @remarks
	 * The index addresses the root message's attachments. An attachment that embeds a message
	 * (`embedded`) burns its `0x3701000D` storage as a standalone `.msg`, named by the first
	 * non-empty of `fileName`, `fileNameShort`, the embedded subject with `.msg` appended, the
	 * display name with `.msg` appended, and `FALLBACK_ATTACHMENT_NAME`. When the embedded message
	 * carries no `PidTagMessageCodepage` of its own and a storage that holds it does, the burn
	 * appends that codepage to the standalone file's property stream, so the file decodes its
	 * `PT_STRING8` values as the parse did when the embedded property stream holds whole 16-byte
	 * entries and no zero tag; a codepage that only `options.encoding` supplies is never written.
	 * An attachment that holds that storage without embedding a message burns the storage as its
	 * own compound file. Every other attachment reads its `entry` stream, or zero bytes when it has
	 * none.
	 *
	 * @param index - Zero-based index into the parsed attachment list
	 * @returns File name and raw binary content
	 * @throws {@link MSGError} with code `RANGE` when the index is out of bounds,
	 * for every index when the parsed format is `'eml'`, when the input's buffer is
	 * detached or resized below the span the instance was built over, and when an embedded
	 * message's name, its subject or display name with `.msg` appended, would pass
	 * `HOST_MAX_STRING_LENGTH` code units, and with code `MALFORMED`
	 * when the input's bytes changed after construction so that a chain names a sector the file
	 * does not hold
	 */
	attachment(index: number): MSGAttachment

	/**
	 * Rebuilds the whole parsed message as a standalone CFB/`.msg` binary, from the directory
	 * entry list and allocated sector map read during construction.
	 *
	 * @returns Complete CFB byte stream
	 * @throws {@link MSGError} with code `BURN` when the parsed structure — `.eml` input, or a
	 * missing root entry — cannot be reconstituted, with code `RANGE` when the input's buffer
	 * is detached or resized below the span the instance was built over, and with code `MALFORMED`
	 * when the input's bytes changed after construction so that a chain names a sector the file
	 * does not hold
	 */
	burn(): Uint8Array
}
