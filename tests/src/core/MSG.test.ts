import { describe, it, expect } from 'vitest'
import {
	MSG,
	burnCFB,
	createMSG,
	isMSGError,
	isMSGFile,
	MSG_CATEGORY_DOCUMENT,
	MSG_CATEGORY_ROOT,
	MSG_HEADER_BAT_COUNT_OFFSET,
	MSG_HEADER_BAT_START_OFFSET,
	MSG_HEADER_PROPERTY_START_OFFSET,
	MSG_PROP_NAME_SIZE_OFFSET,
	MIME_MAX_DEPTH,
} from '@src/core'
import { attempt, isSuccess } from '@orkestrel/contract'
import { captureError, requireValue } from '@orkestrel/test'
import {
	asciiBytes,
	patchBytes,
	buildEml,
	toArrayBuffer,
	withByteOffset,
	bigBlockSizeOf,
} from '../../setup.js'
import {
	EMBEDDED_NAMES,
	PROPERTY_TAGS,
	PSETID_APPOINTMENT,
	buildCompressedRTF,
	buildHTMLMessage,
	buildMessageFile,
	buildNameStorage,
	embedMessage,
	encodeFileTimeValue,
	encodeFixedValue,
	encodeNameString,
	encodeUnicodeValue,
	readFixture,
} from '../../setupServer.js'

// Mirrors src/core/MSG.ts 1:1, as `.claude/rules/tests.md` § Test contract requires:
// the single MSG class parses both .eml (RFC 2822 / MIME) and .msg (CFB/OLE2) input
// eagerly in its constructor, throwing a typed MSGError on malformed/unsupported input.
// createMSG wraps the same construction, surfacing every parse failure as a
// Failure<MSGError> in the returned Result<MSGInterface, MSGError> rather
// than throwing it; an unexpected non-MSGError error still propagates.

// === eml parsing

describe('MSG — eml input', () => {
	it('parses an eml file into an "eml" chain with fields undefined', () => {
		const source = 'Subject: Hello\r\nFrom: a@example.com\r\nTo: b@example.com\r\n\r\nBody text'
		const bytes = new TextEncoder().encode(source)
		const msg = new MSG({ bytes, name: 'message.eml' })

		expect(msg.chain.format).toBe('eml')
		expect(msg.chain.messages.length).toBe(1)
		expect(msg.fields).toBeUndefined()
	})

	it('decodes an 8bit text body in its declared charset', () => {
		const bytes = buildEml(
			[['Content-Type', 'text/plain; charset=iso-8859-1']],
			'Caf\xe9 \x93q\x94',
		)
		const message = requireValue(new MSG({ bytes, name: 'message.eml' }).chain.messages[0])
		expect(message.text).toBe('Café “q”')
	})

	it('keeps every byte of a binary attachment and leaves it intact after the input changes', () => {
		const every = String.fromCharCode(...Array.from({ length: 256 }, (_, index) => index))
		const bytes = buildEml(
			[['Content-Type', 'multipart/mixed; boundary="ZZ"']],
			'--ZZ\r\nContent-Type: application/octet-stream\r\nContent-Transfer-Encoding: binary\r\n' +
				`Content-Disposition: attachment; filename="all.bin"\r\n\r\n${every}\r\n--ZZ--\r\n`,
		)
		const message = requireValue(new MSG({ bytes, name: 'message.eml' }).chain.messages[0])
		bytes.fill(0)
		const attachment = requireValue(message.attachments[0])
		expect(Array.from(attachment.bytes)).toEqual(Array.from({ length: 256 }, (_, index) => index))
	})

	it('reads an RFC 2231 extended filename in its declared charset', () => {
		const bytes = buildEml(
			[['Content-Type', 'multipart/mixed; boundary="ZZ"']],
			"--ZZ\r\nContent-Disposition: attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf\r\n\r\nx\r\n--ZZ--",
		)
		const message = requireValue(new MSG({ bytes, name: 'message.eml' }).chain.messages[0])
		expect(message.attachments.map((attachment) => attachment.name)).toEqual(['résumé.pdf'])
	})

	it('reads a quoted filename that holds a semicolon whole', () => {
		const bytes = buildEml(
			[['Content-Type', 'multipart/mixed; boundary="ZZ"']],
			'--ZZ\r\nContent-Disposition: attachment; filename="a;b.pdf"\r\n\r\nx\r\n--ZZ--',
		)
		const message = requireValue(new MSG({ bytes, name: 'message.eml' }).chain.messages[0])
		expect(message.attachments.map((attachment) => attachment.name)).toEqual(['a;b.pdf'])
	})

	it('splits a To list into one entry per mailbox, a quoted name holding a comma included', () => {
		const bytes = buildEml(
			[['To', 'Team <team@example.test>, "Roe, Rick" <rick@example.test>']],
			'Body',
		)
		const message = requireValue(new MSG({ bytes, name: 'message.eml' }).chain.messages[0])
		expect(message.to).toEqual(['Team <team@example.test>', 'Roe, Rick <rick@example.test>'])
	})

	it('reads a Subject that holds a semicolon whole', () => {
		const bytes = buildEml([['Subject', 'Minutes; draft two']], 'Body')
		const message = requireValue(new MSG({ bytes, name: 'message.eml' }).chain.messages[0])
		expect(message.subject).toBe('Minutes; draft two')
	})

	it('chains a forwarded message after the root and keeps its bytes as a root attachment', () => {
		const enclosed = 'From: inner@example.test\r\nSubject: Inner\r\n\r\ninner text'
		const bytes = buildEml(
			[
				['Subject', 'Outer'],
				['Content-Type', 'multipart/mixed; boundary="ZZ"'],
			],
			`--ZZ\r\nContent-Type: text/plain\r\n\r\nouter text\r\n--ZZ\r\nContent-Type: message/rfc822\r\n\r\n${enclosed}\r\n--ZZ--`,
		)
		const { messages } = new MSG({ bytes, name: 'message.eml' }).chain
		bytes.fill(0)

		expect(messages.map((message) => [message.subject, message.from, message.text])).toEqual([
			['Outer', '', 'outer text'],
			['Inner', 'inner@example.test', 'inner text'],
		])
		expect(messages[0]?.attachments.map((attachment) => attachment.bytes)).toStrictEqual([
			asciiBytes(enclosed),
		])
	})

	it('gives an unnamed inline image its Content-ID as the id', () => {
		const bytes = buildEml(
			[['Content-Type', 'multipart/related; boundary="ZZ"']],
			'--ZZ\r\nContent-Type: text/html\r\n\r\n<img src="cid:logo@x">\r\n' +
				'--ZZ\r\nContent-Type: image/png\r\nContent-Transfer-Encoding: base64\r\nContent-ID: <logo@x>\r\n\r\n' +
				'iVBORw==\r\n--ZZ--',
		)
		const message = requireValue(new MSG({ bytes, name: 'message.eml' }).chain.messages[0])
		expect(message.attachments.map((attachment) => [attachment.id, attachment.mimeType])).toEqual([
			['logo@x', 'image/png'],
		])
	})

	it('throws MSGError CYCLE when enclosed messages nest past the maximum depth', () => {
		const opening = 'Content-Type: message/rfc822\r\n\r\n'.repeat(MIME_MAX_DEPTH + 1)
		const bytes = asciiBytes(`${opening}Subject: Deep\r\n\r\nleaf`)
		const thrown = captureError(() => new MSG({ bytes, name: 'message.eml' }))
		expect(isMSGError(thrown) && thrown.code).toBe('CYCLE')
	})
})

// === msg parsing — happy path across all four fixtures

describe('MSG — msg input', () => {
	it.each([
		['test.msg', 1],
		['attachmentFiles.msg', 1],
		['msgInMsg.msg', 2],
		['unicode1.msg', 1],
	] as const)('parses %s into a "msg" chain of %i messages with defined fields', (name, count) => {
		const msg = new MSG(toArrayBuffer(readFixture(name)))

		expect(msg.chain.format).toBe('msg')
		expect(msg.chain.messages).toHaveLength(count)
		expect(msg.fields).toBeDefined()
		expect(msg.fields?.category).toBe('msg')
	})
})

describe('MSG — embedded messages', () => {
	it('chains the message msgInMsg.msg embeds after the root, with its own subject, sender, and text', () => {
		const msg = new MSG(toArrayBuffer(readFixture('msgInMsg.msg')))
		const inner = requireValue(msg.chain.messages[1])

		expect(msg.chain.messages[0]?.subject).toBe('I have attachments!')
		expect(inner.subject).toBe('Microsoft Outlook テスト メッセージ')
		expect(inner.from).toBe('Microsoft Outlook <xmailuser@xmailserver.test>')
		expect(inner.text).toContain('Microsoft Outlook')
	})

	it('keeps the embedding attachment among the root attachments as the standalone file attachment() burns', () => {
		const msg = new MSG(toArrayBuffer(readFixture('msgInMsg.msg')))
		const index = (msg.fields?.attachments ?? []).findIndex((field) => field.embedded === true)
		const burned = msg.attachment(index)
		const kept = requireValue(msg.chain.messages[0]?.attachments[index])

		expect(kept.name).toBe(burned.name)
		expect(kept.bytes).toStrictEqual(burned.bytes)
		expect(new MSG(kept.bytes).chain.messages[0]?.subject).toBe(msg.chain.messages[1]?.subject)
	})

	it('chains two levels of embedding and two sibling embedded messages depth-first in document order', () => {
		const bytes = buildMessageFile({
			streams: [[PROPERTY_TAGS.subject, encodeUnicodeValue('Root')]],
			attachments: [
				embedMessage({
					streams: [[PROPERTY_TAGS.subject, encodeUnicodeValue('First')]],
					attachments: [
						embedMessage({ streams: [[PROPERTY_TAGS.subject, encodeUnicodeValue('Deep')]] }),
					],
				}),
				{ streams: [[PROPERTY_TAGS.attachData, asciiBytes('plain')]] },
				embedMessage({ streams: [[PROPERTY_TAGS.subject, encodeUnicodeValue('Second')]] }),
			],
		})
		const { messages } = new MSG(bytes).chain

		expect(messages.map((message) => message.subject)).toEqual(['Root', 'First', 'Deep', 'Second'])
		expect(
			messages.map((message) => message.attachments.map((attachment) => attachment.name)),
		).toEqual([['First.msg', 'unknown', 'Second.msg'], ['Deep.msg'], [], []])
	})

	it('reads an embedded message own recipients, attachments, and the date its 24-byte property header precedes', () => {
		const bytes = buildMessageFile({
			attachments: [
				embedMessage({
					properties: [
						[PROPERTY_TAGS.deliveryTime, encodeFileTimeValue(new Date('2026-12-01T10:00:00Z'))],
					],
					streams: [[PROPERTY_TAGS.body, encodeUnicodeValue('inner text')]],
					recipients: [
						{
							properties: [[PROPERTY_TAGS.recipientType, encodeFixedValue(1)]],
							streams: [
								[PROPERTY_TAGS.displayName, encodeUnicodeValue('Ann')],
								[PROPERTY_TAGS.smtpAddress, encodeUnicodeValue('ann@example.test')],
							],
						},
					],
					attachments: [
						{
							streams: [
								[PROPERTY_TAGS.fileName, encodeUnicodeValue('inner.txt')],
								[PROPERTY_TAGS.attachData, asciiBytes('inner bytes')],
							],
						},
					],
				}),
			],
		})
		const inner = requireValue(new MSG(bytes).chain.messages[1])

		expect(inner.date?.toISOString()).toBe('2026-12-01T10:00:00.000Z')
		expect(inner.text).toBe('inner text')
		expect(inner.to).toEqual(['Ann <ann@example.test>'])
		expect(
			inner.attachments.map((attachment) => [attachment.name, attachment.bytes]),
		).toStrictEqual([['inner.txt', asciiBytes('inner bytes')]])
	})

	it.each(EMBEDDED_NAMES)('names an embedding attachment by %s', (_, streams, subject, name) => {
		const bytes = buildMessageFile({
			attachments: [
				embedMessage(
					{
						streams:
							subject === undefined ? [] : [[PROPERTY_TAGS.subject, encodeUnicodeValue(subject)]],
					},
					streams,
				),
			],
		})

		expect(
			new MSG(bytes).chain.messages[0]?.attachments.map((attachment) => attachment.name),
		).toEqual([name])
	})

	it('keeps a custom storage attachment as a standalone compound file and chains no message for it', () => {
		const ole = asciiBytes('ole stream')
		const bytes = buildMessageFile({
			attachments: [
				{
					properties: [[PROPERTY_TAGS.attachMethod, encodeFixedValue(6)]],
					streams: [[PROPERTY_TAGS.fileName, encodeUnicodeValue('drawing.bin')]],
					object: { nodes: [{ name: 'Contents', bytes: ole }] },
				},
			],
		})
		const { messages } = new MSG(bytes).chain
		const kept = requireValue(messages[0]?.attachments[0])
		const view = new DataView(kept.bytes.buffer, kept.bytes.byteOffset, kept.bytes.byteLength)

		expect(messages).toHaveLength(1)
		expect(kept.name).toBe('drawing.bin')
		expect(isMSGFile(view)).toBe(true)
		expect(Buffer.from(kept.bytes).includes(Buffer.from(ole))).toBe(true)
	})

	it('keeps an attachment with no data stream, such as a web reference, with zero bytes', () => {
		const bytes = buildMessageFile({
			attachments: [
				{
					properties: [[PROPERTY_TAGS.attachMethod, encodeFixedValue(7)]],
					streams: [[PROPERTY_TAGS.fileName, encodeUnicodeValue('shared.docx')]],
				},
			],
		})

		expect(new MSG(bytes).chain.messages[0]?.attachments).toStrictEqual([
			{ name: 'shared.docx', mimeType: 'application/octet-stream', bytes: new Uint8Array(0) },
		])
	})
})

describe('MSG — hidden and identified attachments', () => {
	it('keeps a hidden attachment and gives an attachment its content id without angle brackets', () => {
		const bytes = buildMessageFile({
			attachments: [
				{
					properties: [[PROPERTY_TAGS.hidden, encodeFixedValue(1)]],
					streams: [
						[PROPERTY_TAGS.fileName, encodeUnicodeValue('logo.png')],
						[PROPERTY_TAGS.mimeType, encodeUnicodeValue('image/png')],
						[PROPERTY_TAGS.contentId, encodeUnicodeValue('<logo@example.test>')],
						[PROPERTY_TAGS.attachData, asciiBytes('png')],
					],
				},
				{ streams: [[PROPERTY_TAGS.attachData, asciiBytes('plain')]] },
			],
		})
		const message = requireValue(new MSG(bytes).chain.messages[0])

		expect(message.attachments).toStrictEqual([
			{
				name: 'logo.png',
				mimeType: 'image/png',
				bytes: asciiBytes('png'),
				id: 'logo@example.test',
			},
			{ name: 'unknown', mimeType: 'application/octet-stream', bytes: asciiBytes('plain') },
		])
	})
})

describe('MSG — codepage of PT_STRING8 values', () => {
	const cyrillic = Uint8Array.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2])
	const codepage1251 = buildMessageFile({
		properties: [[PROPERTY_TAGS.messageCodepage, encodeFixedValue(1251)]],
		streams: [[PROPERTY_TAGS.subjectString8, cyrillic]],
		recipients: [{ streams: [[PROPERTY_TAGS.displayNameString8, cyrillic]] }],
		attachments: [
			{
				streams: [
					[PROPERTY_TAGS.fileNameString8, cyrillic],
					[PROPERTY_TAGS.attachData, asciiBytes('x')],
				],
			},
			embedMessage({ streams: [[PROPERTY_TAGS.subjectString8, cyrillic]] }),
			embedMessage({
				properties: [[PROPERTY_TAGS.messageCodepage, encodeFixedValue(20866)]],
				streams: [[PROPERTY_TAGS.subjectString8, cyrillic]],
			}),
		],
	})

	it('decodes a subject, a recipient name, and an attachment name in the codepage messageCodepage names', () => {
		const msg = new MSG(codepage1251)

		expect(msg.fields?.subject).toBe('Привет')
		expect(msg.fields?.recipients?.[0]?.name).toBe('Привет')
		expect(msg.fields?.attachments?.[0]?.fileName).toBe('Привет')
	})

	it('decodes an embedded message in its own messageCodepage, else in the codepage of the message that embeds it', () => {
		const subjects = new MSG(codepage1251).chain.messages.map((message) => message.subject)

		expect(subjects).toEqual(['Привет', 'Привет', 'оПХБЕР'])
	})

	it('decodes in the encoding option ahead of messageCodepage', () => {
		expect(new MSG(codepage1251, { encoding: 'windows-1252' }).fields?.subject).toBe('Ïðèâåò')
	})

	it('decodes in windows-1252 for a messageCodepage the host cannot decode', () => {
		const bytes = buildMessageFile({
			properties: [[PROPERTY_TAGS.messageCodepage, encodeFixedValue(50225)]],
			streams: [[PROPERTY_TAGS.subjectString8, cyrillic]],
		})

		expect(new MSG(bytes).fields?.subject).toBe('Ïðèâåò')
	})
})

describe('MSG — named properties', () => {
	it('resolves a numeric named property whose long id is odd, such as appointmentStart (0x820D)', () => {
		const bytes = buildMessageFile({
			properties: [[0x80000040, encodeFileTimeValue(new Date('2026-12-01T10:00:00Z'))]],
			nodes: [buildNameStorage([{ set: PSETID_APPOINTMENT, lid: 0x820d }])],
		})
		const start = new MSG(bytes).fields?.appointmentStart

		expect(start === undefined ? undefined : new Date(start).toISOString()).toBe(
			'2026-12-01T10:00:00.000Z',
		)
	})

	it('keys no field by a string entry whose name offset reads as a mapped long id, such as appointmentLocation (0x8208)', () => {
		const storage = buildNameStorage([
			{ set: PSETID_APPOINTMENT, name: 'x'.repeat(0x8204 / 2) },
			{ set: PSETID_APPOINTMENT, name: 'Location' },
		])
		const fields = new MSG(
			buildMessageFile({ streams: [[0x8001001f, encodeUnicodeValue('Room 4')]], nodes: [storage] }),
		).fields

		expect(fields?.appointmentLocation).toBeUndefined()
	})

	it.each(
		['attachments', '__proto__', 'constructor', 'subject'].flatMap(
			(name) =>
				[
					['string entry', name, buildNameStorage([{ set: PSETID_APPOINTMENT, name }])],
					[
						'odd numeric long id beside',
						name,
						buildNameStorage([{ set: PSETID_APPOINTMENT, lid: 1 }], encodeNameString(name, 1)),
					],
				] as const,
		),
	)('keys no field by a %s naming %s in the string stream', (_, __, storage) => {
		const bytes = buildMessageFile({
			streams: [
				[PROPERTY_TAGS.subject, encodeUnicodeValue('Named')],
				[0x8000001f, encodeUnicodeValue('file value')],
			],
			nodes: [storage],
		})
		const result = attempt(() => new MSG(bytes))
		const fields = result.success ? result.value.fields : undefined

		expect(result.success || isMSGError(result.error)).toBe(true)
		expect(fields?.subject).toBe('Named')
		expect(fields?.attachments).toEqual([])
		expect(Object.getPrototypeOf(fields)).toBe(Object.prototype)
		expect(Object.values(fields ?? {})).not.toContain('file value')
	})
})

describe('MSG — html of a msg input', () => {
	it.each(['test.msg', 'attachmentFiles.msg', 'msgInMsg.msg', 'unicode1.msg'])(
		'reads the HTML the RTF body of %s encapsulates',
		(name) => {
			const html = requireValue(new MSG(toArrayBuffer(readFixture(name))).chain.messages[0]).html

			expect(html.length).toBeGreaterThan(0)
			expect(html).toMatch(/^\s*<[!a-z]/iu)
		},
	)

	it('decodes a binary PidTagHtml in windows-1251 under internet codepage 1251', () => {
		const html = Uint8Array.from([
			0x3c, 0x62, 0x3e, 0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x3c, 0x2f, 0x62, 0x3e,
		])
		const message = new MSG(buildHTMLMessage({ html, internetCodepage: 1251 })).chain.messages[0]

		expect(message?.html).toBe('<b>Привет</b>')
	})

	it('reads the string PidTagHtml ahead of the binary one, and the binary one ahead of the RTF body', () => {
		const binary = new TextEncoder().encode('<i>binary</i>')
		const compressedRTF = buildCompressedRTF(
			new TextEncoder().encode('{\\rtf1\\fromhtml1 {\\*\\htmltag <u>}rtf{\\*\\htmltag </u>}}'),
		)
		const sources = [
			{ bodyHTML: '<s>string</s>', html: binary, compressedRTF },
			{ html: binary, compressedRTF },
			{ compressedRTF },
		]

		expect(
			sources.map((parts) => new MSG(buildHTMLMessage(parts)).chain.messages[0]?.html),
		).toEqual(['<s>string</s>', '<i>binary</i>', '<u>rtf</u>'])
	})
})

// === Constructor input forms

describe('MSG — constructor accepts ArrayBuffer and Uint8Array forms identically', () => {
	it('parses identically from an ArrayBuffer, a zero-offset Uint8Array, and a non-zero-offset Uint8Array view', () => {
		const bytes = readFixture('test.msg')

		const fromArrayBuffer = new MSG(toArrayBuffer(bytes))
		const fromZeroOffsetView = new MSG(bytes.slice())
		const fromNonZeroOffsetView = new MSG(withByteOffset(bytes, 37))

		expect(fromZeroOffsetView.fields?.category).toBe('msg')
		expect(fromNonZeroOffsetView.fields?.category).toBe('msg')
		expect(fromNonZeroOffsetView.fields?.subject).toBe(fromArrayBuffer.fields?.subject)
		expect(fromNonZeroOffsetView.fields?.senderName).toBe(fromArrayBuffer.fields?.senderName)
		expect(fromNonZeroOffsetView.fields?.body).toBe(fromArrayBuffer.fields?.body)
		expect(fromNonZeroOffsetView.fields?.attachments?.length ?? 0).toBe(
			fromArrayBuffer.fields?.attachments?.length ?? 0,
		)
		expect(fromZeroOffsetView.fields?.subject).toBe(fromArrayBuffer.fields?.subject)
	})
})

// === Adversarial CFB corpus (ported from the retired MSGReader.test.ts)

describe('MSG — corrupted FAT sector count', () => {
	it('throws a structural MSGError instead of hanging or exhausting memory', () => {
		const bytes = readFixture('test.msg')
		const huge = 0x7fffffff
		const patched = patchBytes(bytes, [
			[MSG_HEADER_BAT_COUNT_OFFSET, huge & 0xff],
			[MSG_HEADER_BAT_COUNT_OFFSET + 1, (huge >>> 8) & 0xff],
			[MSG_HEADER_BAT_COUNT_OFFSET + 2, (huge >>> 16) & 0xff],
			[MSG_HEADER_BAT_COUNT_OFFSET + 3, (huge >>> 24) & 0xff],
		])

		const thrown = captureError(() => new MSG(toArrayBuffer(patched)))
		expect(isMSGError(thrown)).toBe(true)
	})
})

describe('MSG — a FAT sector chain that points back at itself', () => {
	it('terminates promptly with an MSGError instead of looping forever', () => {
		const bytes = readFixture('test.msg')
		const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

		const bigBlockSize = bigBlockSizeOf(bytes)
		const bigBlockLength = bigBlockSize / 4
		const propertyStart = header.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true)
		const firstFatSector = header.getInt32(MSG_HEADER_BAT_START_OFFSET, true)

		// propertyStart must land in the first FAT block (block 0) for this
		// single-patch cycle to hit the property chain directly.
		expect(propertyStart).toBeGreaterThanOrEqual(0)
		expect(propertyStart).toBeLessThan(bigBlockLength)

		// The FAT entry for `propertyStart`'s own sector lives inside the
		// first FAT sector, at 4 bytes per entry — patch it to point back at
		// `propertyStart` itself, forming a one-hop self-cycle.
		const entryOffset = (firstFatSector + 1) * bigBlockSize + propertyStart * 4
		const patched = patchBytes(bytes, [
			[entryOffset, propertyStart & 0xff],
			[entryOffset + 1, (propertyStart >>> 8) & 0xff],
			[entryOffset + 2, (propertyStart >>> 16) & 0xff],
			[entryOffset + 3, (propertyStart >>> 24) & 0xff],
		])

		const thrown = captureError(() => new MSG(toArrayBuffer(patched)))
		expect(isMSGError(thrown)).toBe(true)
		expect(isMSGError(thrown) && (thrown.code === 'CYCLE' || thrown.code === 'MALFORMED')).toBe(
			true,
		)
	})
})

describe('MSG — a directory entry name-size field set to an adversarial value', () => {
	it('clamps the name read instead of driving a raw RangeError past the entry', () => {
		const bytes = readFixture('test.msg')
		const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

		const bigBlockSize = bigBlockSizeOf(bytes)
		const propertyStart = header.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true)
		const entryOffset = (propertyStart + 1) * bigBlockSize
		const nameSizeOffset = entryOffset + MSG_PROP_NAME_SIZE_OFFSET

		// 0xFFFE claims a ~65KB name — far beyond the 64-byte CFB name field —
		// which, unclamped, would drive readUTF16String's raw getUint16 reads
		// past the view's bounds and throw a raw RangeError near EOF.
		const patched = patchBytes(bytes, [
			[nameSizeOffset, 0xfe],
			[nameSizeOffset + 1, 0xff],
		])

		const result = attempt(() => new MSG(toArrayBuffer(patched)))
		const instance = result.success ? result.value : undefined
		const thrown = result.success ? undefined : result.error
		// Clamped to the entry's own 31-unit capacity, the read stays in
		// bounds — either parse succeeds outright, or any failure surfaces
		// as a typed MSGError, never a raw RangeError.
		expect(instance !== undefined || isMSGError(thrown)).toBe(true)
	})
})

describe('MSG — a directory entry name-size field set to an odd byte count', () => {
	it('reads the whole code units the odd size holds, parsing as the even size beside it does', () => {
		const bytes = readFixture('test.msg')
		const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
		const propertyStart = header.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true)
		const nameSizeOffset = (propertyStart + 1) * bigBlockSizeOf(bytes) + MSG_PROP_NAME_SIZE_OFFSET

		const odd = new MSG(toArrayBuffer(patchBytes(bytes, [[nameSizeOffset, 11]])))
		const even = new MSG(toArrayBuffer(patchBytes(bytes, [[nameSizeOffset, 12]])))

		expect(odd.fields?.subject).toBe('asdf')
		expect(odd.fields?.subject).toBe(even.fields?.subject)
	})
})

// === createMSG — total Result boundary

describe('MSG — createMSG never throws', () => {
	it('returns a Success for valid msg bytes', () => {
		const result = createMSG(toArrayBuffer(readFixture('test.msg')))
		expect(isSuccess(result)).toBe(true)
		if (!isSuccess(result)) throw new Error('unreachable')
		expect(result.value.chain.format).toBe('msg')
	})

	it('returns a Failure with an MSGError for unsupported bytes', () => {
		const bytes = new TextEncoder().encode('hello world')
		const result = createMSG(toArrayBuffer(bytes))
		expect(isSuccess(result)).toBe(false)
		if (isSuccess(result)) throw new Error('unreachable')
		expect(isMSGError(result.error)).toBe(true)
		if (!isMSGError(result.error)) throw new Error('unreachable')
		expect(result.error.code).toBe('UNSUPPORTED')
	})
})

// === attachment(index)

describe('MSG — attachmentFiles.msg exposes attachments', () => {
	it('lists attachments with a file name and readable binary content', () => {
		const msg = new MSG(toArrayBuffer(readFixture('attachmentFiles.msg')))
		const attachments = msg.fields?.attachments ?? []
		expect(attachments.length).toBeGreaterThan(0)

		for (const index of attachments.keys()) {
			const result = msg.attachment(index)
			expect(typeof result.name).toBe('string')
			expect(result.name.length).toBeGreaterThan(0)
			expect(result.bytes).toBeInstanceOf(Uint8Array)
		}
	})
})

describe('MSG — msgInMsg.msg exercises an embedded .msg attachment', () => {
	it('marks the embedded entry as inner MSG content with parsed inner fields', () => {
		const msg = new MSG(toArrayBuffer(readFixture('msgInMsg.msg')))
		const attachments = msg.fields?.attachments ?? []

		const inner = attachments.find((attachment) => attachment.embedded === true)
		expect(inner).toBeDefined()
		if (inner === undefined) throw new Error('expected an embedded MSG attachment')

		expect(inner.nested).toBeDefined()
		expect(inner.nested?.category).toBe('msg')
	})

	it('reads the embedded .msg binary content as a valid CFB file via attachment()', () => {
		const msg = new MSG(toArrayBuffer(readFixture('msgInMsg.msg')))
		const attachments = msg.fields?.attachments ?? []
		const innerIndex = attachments.findIndex((attachment) => attachment.embedded === true)
		expect(innerIndex).toBeGreaterThanOrEqual(0)

		const result = msg.attachment(innerIndex)
		const view = new DataView(result.bytes.buffer, result.bytes.byteOffset, result.bytes.byteLength)
		expect(isMSGFile(view)).toBe(true)

		const innerMsg = new MSG(toArrayBuffer(result.bytes))
		expect(innerMsg.fields?.category).toBe('msg')
		const innerAttachment = requireValue(attachments[innerIndex])
		expect(innerMsg.fields?.subject).toBe(innerAttachment.nested?.subject)
	})
})

describe('MSG — attachment() range errors', () => {
	it('throws an MSGError with code RANGE for a negative index', () => {
		const msg = new MSG(toArrayBuffer(readFixture('test.msg')))

		const thrown = captureError(() => msg.attachment(-1))
		expect(isMSGError(thrown)).toBe(true)
		expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
	})

	it('throws an MSGError with code RANGE for an index past the end', () => {
		const msg = new MSG(toArrayBuffer(readFixture('test.msg')))

		const thrown = captureError(() => msg.attachment(9999))
		expect(isMSGError(thrown)).toBe(true)
		expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
	})
})

// === burn() round-trip — re-parse equivalence, not byte-identity

describe('MSG — burn() round-trip', () => {
	it.each(['test.msg', 'attachmentFiles.msg', 'msgInMsg.msg', 'unicode1.msg'])(
		'rebuilds %s into an openable CFB file with the same subject, body, attachment count, and recipients',
		(name) => {
			const original = new MSG(toArrayBuffer(readFixture(name)))
			const burned = original.burn()

			const view = new DataView(burned.buffer, burned.byteOffset, burned.byteLength)
			expect(isMSGFile(view)).toBe(true)

			const reparsed = new MSG(toArrayBuffer(burned))

			expect(reparsed.chain.format).toBe('msg')
			expect(reparsed.fields?.subject).toBe(original.fields?.subject)
			expect(reparsed.fields?.body).toBe(original.fields?.body)
			expect(reparsed.fields?.attachments?.length ?? 0).toBe(
				original.fields?.attachments?.length ?? 0,
			)

			const originalMessage = requireValue(original.chain.messages[0])
			const reparsedMessage = requireValue(reparsed.chain.messages[0])
			expect(reparsedMessage.to).toStrictEqual(originalMessage.to)
			expect(reparsedMessage.cc).toStrictEqual(originalMessage.cc)
		},
	)

	it('preserves each attachment name and content bytes through burn() + re-parse for attachmentFiles.msg', () => {
		const original = new MSG(toArrayBuffer(readFixture('attachmentFiles.msg')))
		const burned = original.burn()
		const reparsed = new MSG(toArrayBuffer(burned))

		const originalCount = original.fields?.attachments?.length ?? 0
		for (const i of Array.from({ length: originalCount }, (_, index) => index)) {
			const originalAttachment = original.attachment(i)
			const reparsedAttachment = reparsed.attachment(i)
			expect(reparsedAttachment.name).toBe(originalAttachment.name)
			expect(reparsedAttachment.bytes.length).toBe(originalAttachment.bytes.length)
			expect(Array.from(reparsedAttachment.bytes)).toStrictEqual(
				Array.from(originalAttachment.bytes),
			)
		}
	})
})

// === encoding option

describe('MSG — encoding option', () => {
	const cyrillic = new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2])
	const burned = burnCFB([
		{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, length: 0, children: [1] },
		{
			name: '__substg1.0_0037001E',
			category: MSG_CATEGORY_DOCUMENT,
			length: cyrillic.length,
			provider: () => cyrillic,
		},
	])

	it('parses successfully with { encoding: "latin1" }', () => {
		const msg = new MSG(toArrayBuffer(readFixture('test.msg')), { encoding: 'latin1' })
		expect(msg.fields?.category).toBe('msg')
	})

	it('decodes a PT_STRING8 subject in the named encoding', () => {
		expect(new MSG(burned, { encoding: 'windows-1251' }).fields?.subject).toBe('Привет')
	})

	it('decodes a PT_STRING8 subject as windows-1252 when no encoding is named', () => {
		expect(new MSG(burned).fields?.subject).toBe('Ïðèâåò')
	})

	it('throws MSGError UNSUPPORTED naming the encoding the host refuses', () => {
		const thrown = captureError(
			() => new MSG(toArrayBuffer(readFixture('test.msg')), { encoding: 'x-unknown' }),
		)
		expect(isMSGError(thrown) && thrown.code).toBe('UNSUPPORTED')
		expect(isMSGError(thrown) && thrown.context?.encoding).toBe('x-unknown')
	})

	it('refuses an unsupported encoding before reading eml input', () => {
		const bytes = buildEml([['Subject', 'Hi']], 'body')
		const thrown = captureError(
			() => new MSG({ bytes, name: 'message.eml' }, { encoding: 'utf-7' }),
		)
		expect(isMSGError(thrown) && thrown.code).toBe('UNSUPPORTED')
	})
})

// === end-to-end multipart eml integration (MIME leaves are unit-tested in
// parsers.test.ts; this pins the integration path through MSG itself)

describe('MSG — end-to-end multipart/alternative eml', () => {
	it('decodes a base64 text/plain part and a plain text/html part through the MSG chain', () => {
		const encodedText = Buffer.from('Hello, World!').toString('base64')
		const boundary = 'BOUNDARY1'
		const body =
			`--${boundary}\r\n` +
			'Content-Type: text/plain; charset=utf-8\r\n' +
			'Content-Transfer-Encoding: base64\r\n\r\n' +
			`${encodedText}\r\n` +
			`--${boundary}\r\n` +
			'Content-Type: text/html\r\n\r\n' +
			'<p>Hello, World!</p>\r\n' +
			`--${boundary}--`

		const bytes = buildEml(
			[
				['Subject', 'Multipart test'],
				['From', 'alice@example.com'],
				['To', 'bob@example.com'],
				['Content-Type', `multipart/alternative; boundary="${boundary}"`],
			],
			body,
		)

		const msg = new MSG({ bytes, name: 'message.eml' })

		expect(msg.chain.format).toBe('eml')
		expect(msg.chain.messages).toHaveLength(1)

		const message = requireValue(msg.chain.messages[0])
		expect(message.subject).toBe('Multipart test')
		expect(message.text).toBe('Hello, World!')
		expect(message.html).toBe('<p>Hello, World!</p>')
	})
})

// === typed-error behavior — MSGError, never a raw RangeError

describe('MSG — non-CFB / malformed input throws typed MSGError', () => {
	it('throws MSGError UNSUPPORTED for bytes lacking the CFB magic header', () => {
		const bytes = new TextEncoder().encode('hello world')

		const thrown = captureError(() => new MSG(toArrayBuffer(bytes)))
		expect(isMSGError(thrown)).toBe(true)
		if (!isMSGError(thrown)) throw new Error('unreachable')
		expect(thrown.code).toBe('UNSUPPORTED')
	})

	it('throws MSGError UNSUPPORTED for an empty buffer', () => {
		const thrown = captureError(() => new MSG(new ArrayBuffer(0)))
		expect(isMSGError(thrown)).toBe(true)
		if (!isMSGError(thrown)) throw new Error('unreachable')
		expect(thrown.code).toBe('UNSUPPORTED')
	})

	it('throws a structural MSGError (not a raw RangeError) for a fixture truncated to 700 bytes', () => {
		const bytes = readFixture('test.msg').slice(0, 700)

		const thrown = captureError(() => new MSG(toArrayBuffer(bytes)))
		expect(isMSGError(thrown)).toBe(true)
	})
})
