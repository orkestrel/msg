import type { MessageFixture } from '../../setupServer.js'
import { describe, it, expect } from 'vitest'
import {
	MSG,
	burnCFB,
	isMSGError,
	matchesMSG,
	MSG_CATEGORY_DOCUMENT,
	MSG_CATEGORY_ROOT,
	MSG_END_OF_CHAIN,
	MSG_HEADER_BAT_COUNT_OFFSET,
	MSG_HEADER_BAT_START_OFFSET,
	MSG_HEADER_PROPERTY_START_OFFSET,
	MSG_HEADER_SBAT_START_OFFSET,
	MSG_PROP_CATEGORY_OFFSET,
	MSG_PROP_CHILD_PROPERTY_OFFSET,
	MSG_PROP_NAME_SIZE_OFFSET,
	MSG_PROP_NEXT_PROPERTY_OFFSET,
	MSG_PROP_PREVIOUS_PROPERTY_OFFSET,
	MSG_PROP_SIZE_OFFSET,
	MSG_PROP_START_BLOCK_OFFSET,
	MSG_MAX_HIERARCHY_DEPTH,
	MSG_SECTOR_SIZE,
	MIME_MAX_DEPTH,
	HOST_MAX_STRING_LENGTH,
	createMSG,
} from '@src/core'
import { attempt } from '@orkestrel/contract'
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
	BURN_EDGES,
	EMBEDDED_NAMES,
	PROPERTY_TAGS,
	PSETID_APPOINTMENT,
	buildBurnFile,
	buildChainFile,
	buildCompoundFile,
	buildCompressedRTF,
	buildHTMLMessage,
	buildMessageFile,
	buildNameStorage,
	computeBurnVolume,
	embedMessage,
	embedPropertyStream,
	encodeFileTimeValue,
	encodeFixedValue,
	encodeMicrosoftUUID,
	encodeNameString,
	encodeUnicodeValue,
	moveStreamTail,
	readFixture,
} from '../../setupServer.js'

// Mirrors src/core/MSG.ts 1:1, as `.claude/rules/tests.md` § Test contract requires:
// the single MSG class parses both .eml (RFC 2822 / MIME) and .msg (CFB/OLE2) input
// eagerly in its constructor, throwing a typed MSGError on malformed/unsupported input.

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
		expect(matchesMSG(kept.bytes)).toBe(true)
		expect(new MSG(kept.bytes).chain.messages[0]?.subject).toBe(msg.chain.messages[1]?.subject)
	})

	it.each([0, 16, 23])(
		'burns an embedded message whose property stream holds %i bytes, short of its 24-byte header, as a file that parses to its subject',
		(length) => {
			const bytes = buildMessageFile({
				attachments: [
					embedPropertyStream(new Uint8Array(length).fill(0x11), [
						[PROPERTY_TAGS.subject, encodeUnicodeValue('Embedded')],
					]),
				],
			})
			const burned = new MSG(bytes).attachment(0).bytes

			expect(matchesMSG(burned)).toBe(true)
			expect(new MSG(burned).fields?.subject).toBe('Embedded')
		},
	)

	it.each([0, 16, 23])(
		'keeps the embedding attachment whose property stream holds %i bytes among the root attachments as the file attachment() burns',
		(length) => {
			const msg = new MSG(
				buildMessageFile({
					attachments: [
						embedPropertyStream(new Uint8Array(length).fill(0x11), [
							[PROPERTY_TAGS.subject, encodeUnicodeValue('Embedded')],
						]),
					],
				}),
			)
			const kept = msg.chain.messages[0]?.attachments ?? []

			expect(msg.chain.messages).toHaveLength(2)
			expect(kept).toHaveLength(1)
			expect(kept[0]?.bytes).toStrictEqual(msg.attachment(0).bytes)
		},
	)

	it.each([
		[0, 32],
		[16, 32],
		[23, 32],
		[24, 32],
		[40, 48],
	])(
		'declares the burned property stream of an embedded message whose stream holds %i bytes at %i bytes',
		(length, size) => {
			const burned = new MSG(
				buildMessageFile({
					attachments: [
						embedPropertyStream(new Uint8Array(length).fill(0x11), [
							[PROPERTY_TAGS.subject, encodeUnicodeValue('Embedded')],
						]),
					],
				}),
			).attachment(0).bytes
			const name = Buffer.from('__properties_version1.0', 'utf16le')
			const entry = Buffer.from(burned).indexOf(name)

			expect([entry % 128, Buffer.from(burned).lastIndexOf(name)]).toEqual([0, entry])
			expect(
				new DataView(burned.buffer, burned.byteOffset).getUint32(
					entry + MSG_PROP_SIZE_OFFSET,
					true,
				),
			).toBe(size)
		},
	)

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

	it('refuses attachment() with RANGE when the embedded subject with .msg appended passes HOST_MAX_STRING_LENGTH, and leaves it out of the chain', () => {
		const msg = new MSG(
			buildMessageFile({
				attachments: [
					embedMessage({
						streams: [
							[PROPERTY_TAGS.subjectString8, new Uint8Array(HOST_MAX_STRING_LENGTH - 3).fill(0x61)],
						],
					}),
				],
			}),
		)
		const thrown = captureError(() => msg.attachment(0))

		expect(isMSGError(thrown) ? [thrown.code, thrown.context] : thrown).toEqual([
			'RANGE',
			{ index: 0, length: HOST_MAX_STRING_LENGTH + 1, max: HOST_MAX_STRING_LENGTH },
		])
		expect(msg.chain.messages[0]?.attachments).toEqual([])
	}, 60_000)

	it('refuses attachment() with RANGE when the display name with .msg appended passes HOST_MAX_STRING_LENGTH', () => {
		const msg = new MSG(
			buildMessageFile({
				attachments: [
					embedMessage({}, [
						[
							PROPERTY_TAGS.displayNameString8,
							new Uint8Array(HOST_MAX_STRING_LENGTH - 3).fill(0x61),
						],
					]),
				],
			}),
		)
		const thrown = captureError(() => msg.attachment(0))

		expect(isMSGError(thrown) ? [thrown.code, thrown.context] : thrown).toEqual([
			'RANGE',
			{ index: 0, length: HOST_MAX_STRING_LENGTH + 1, max: HOST_MAX_STRING_LENGTH },
		])
	}, 60_000)

	it('names an embedding attachment by its file name whatever the length of the embedded subject', () => {
		const msg = new MSG(
			buildMessageFile({
				attachments: [
					embedMessage(
						{
							streams: [
								[
									PROPERTY_TAGS.subjectString8,
									new Uint8Array(HOST_MAX_STRING_LENGTH - 3).fill(0x61),
								],
							],
						},
						[[PROPERTY_TAGS.fileName, encodeUnicodeValue('kept.msg')]],
					),
				],
			}),
		)

		expect(msg.chain.messages[0]?.attachments.map((attachment) => attachment.name)).toEqual([
			'kept.msg',
		])
		expect(msg.attachment(0).name).toBe('kept.msg')
	}, 60_000)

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

		expect(messages).toHaveLength(1)
		expect(kept.name).toBe('drawing.bin')
		expect(matchesMSG(kept.bytes)).toBe(true)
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

// the expected volume comes from the fixture's declared sizes (computeBurnVolume), never from MSG.ts
describe('MSG — burn volume bound', () => {
	it('refuses sibling embeddings that each copy a large named-property stream with RANGE, through new MSG and createMSG', () => {
		const fixture = { embeddings: 256, named: 524288, empty: 0 }
		const bytes = buildBurnFile(fixture)
		const thrown = captureError(() => new MSG(bytes))
		const result = createMSG(bytes)

		expect(isMSGError(thrown) ? [thrown.code, thrown.context] : thrown).toEqual([
			'RANGE',
			{ bytes: computeBurnVolume(fixture), max: 64 * bytes.length },
		])
		expect(result.success ? 'parsed' : isMSGError(result.error) && result.error.code).toBe('RANGE')
		expect(computeBurnVolume(fixture)).toBeGreaterThan(64 * bytes.length)
	})

	it('refuses sibling embeddings under a named-property storage of zero-length streams alone with RANGE', () => {
		const fixture = { embeddings: 256, named: 0, empty: 2048 }
		const bytes = buildBurnFile(fixture)
		const thrown = captureError(() => new MSG(bytes))

		expect(isMSGError(thrown) ? [thrown.code, thrown.context] : thrown).toEqual([
			'RANGE',
			{ bytes: computeBurnVolume(fixture), max: 64 * bytes.length },
		])
		expect(computeBurnVolume(fixture)).toBeGreaterThan(64 * bytes.length)
	})

	it.each(BURN_EDGES)(
		'parses a file with %s whose burns write exactly the bound and refuses it one byte over',
		(_, edge, over) => {
			const bytes = buildBurnFile(edge)
			const overBytes = buildBurnFile(over)
			const thrown = captureError(() => new MSG(overBytes))
			const messages = new MSG(bytes).chain.messages
			// each burned file also writes its header, tables, and sector padding, which the volume leaves out
			const held = messages
				.flatMap((message) => message.attachments)
				.reduce((sum, attachment) => sum + attachment.bytes.byteLength, 0)

			expect(messages).toHaveLength(edge.embeddings + 1)
			expect(held).toBeGreaterThan(64 * bytes.length)
			expect(overBytes.length).toBe(bytes.length)
			expect(computeBurnVolume(edge)).toBe(64 * bytes.length)
			expect(isMSGError(thrown) ? [thrown.code, thrown.context] : thrown).toEqual([
				'RANGE',
				{ bytes: 64 * bytes.length + 1, max: 64 * bytes.length },
			])
		},
	)

	it('refuses sibling embeddings one level down inside an embedded message with RANGE', () => {
		const bytes = buildMessageFile({
			attachments: [
				embedMessage({ attachments: Array.from({ length: 256 }, () => embedMessage({})) }),
			],
			nodes: [buildNameStorage([], new Uint8Array(524288))],
		})
		const thrown = captureError(() => new MSG(bytes))

		expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
	})

	it('still parses a depth-only embedding chain at the hierarchy bound into one message per level', () => {
		// an embedding takes two directory levels, so the deepest chain the bound admits embeds 31 times
		const deepest = MSG_MAX_HIERARCHY_DEPTH / 2 - 1
		const chain = Array.from({ length: deepest }).reduce<MessageFixture>(
			(inner) => ({ attachments: [embedMessage(inner)] }),
			{ attachments: [{ streams: [[PROPERTY_TAGS.attachData, new Uint8Array(1)]] }] },
		)
		const thrown = captureError(
			() => new MSG(buildMessageFile({ attachments: [embedMessage(chain)] })),
		)

		expect(new MSG(buildMessageFile(chain)).chain.messages).toHaveLength(deepest + 1)
		expect(isMSGError(thrown) && thrown.code).toBe('CYCLE')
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

	it('burns an embedded message that carries no codepage as a file that names the codepage it inherits', () => {
		const bytes = new MSG(codepage1251).attachment(1).bytes
		const standalone = new MSG(bytes).fields
		// PidTagMessageCodepage (0x3FFD0003), flags readable and writable (0x06), value 1251 (0x04E3)
		const entry = [0x03, 0x00, 0xfd, 0x3f, 0x06, 0, 0, 0, 0xe3, 0x04, 0, 0, 0, 0, 0, 0]

		expect(standalone?.subject).toBe('Привет')
		expect(standalone?.messageCodepage).toBe(1251)
		expect(Buffer.from(bytes).indexOf(Buffer.from(entry))).toBeGreaterThan(0)
	})

	it.each([0, 16, 23])(
		'burns an embedded message whose property stream holds %i bytes as a file that names the codepage it inherits',
		(length) => {
			const msg = new MSG(
				buildMessageFile({
					properties: [[PROPERTY_TAGS.messageCodepage, encodeFixedValue(1251)]],
					attachments: [
						embedPropertyStream(new Uint8Array(length).fill(0x11), [
							[PROPERTY_TAGS.subjectString8, cyrillic],
						]),
					],
				}),
			)
			const standalone = new MSG(msg.attachment(0).bytes).fields

			expect(msg.chain.messages[1]?.subject).toBe('Привет')
			expect([standalone?.messageCodepage, standalone?.subject]).toEqual([1251, 'Привет'])
		},
	)

	it('burns an embedded message that carries its own codepage with that codepage alone', () => {
		const standalone = new MSG(new MSG(codepage1251).attachment(2).bytes).fields

		expect(standalone?.subject).toBe('оПХБЕР')
		expect(standalone?.messageCodepage).toBe(20866)
	})

	it('burns an embedded message with the codepage of the attachment storage that holds it', () => {
		const bytes = buildMessageFile({
			attachments: [
				{
					properties: [
						[PROPERTY_TAGS.attachMethod, encodeFixedValue(5)],
						[PROPERTY_TAGS.messageCodepage, encodeFixedValue(1251)],
					],
					object: { streams: [[PROPERTY_TAGS.subjectString8, cyrillic]] },
				},
			],
		})

		expect(new MSG(new MSG(bytes).attachment(0).bytes).fields?.subject).toBe('Привет')
	})

	it.each([
		[
			'the root',
			{
				properties: [[PROPERTY_TAGS.messageCodepage, encodeFixedValue(1251)]],
				attachments: [
					embedMessage({
						attachments: [embedMessage({ streams: [[PROPERTY_TAGS.subjectString8, cyrillic]] })],
					}),
				],
			},
		],
		[
			'the embedded message that holds it',
			{
				attachments: [
					embedMessage({
						properties: [[PROPERTY_TAGS.messageCodepage, encodeFixedValue(1251)]],
						attachments: [embedMessage({ streams: [[PROPERTY_TAGS.subjectString8, cyrillic]] })],
					}),
				],
			},
		],
		[
			'the attachment storage that holds the embedded message above it',
			{
				attachments: [
					{
						properties: [
							[PROPERTY_TAGS.attachMethod, encodeFixedValue(5)],
							[PROPERTY_TAGS.messageCodepage, encodeFixedValue(1251)],
						],
						object: {
							attachments: [embedMessage({ streams: [[PROPERTY_TAGS.subjectString8, cyrillic]] })],
						},
					},
				],
			},
		],
	] as const)(
		'burns a message embedded two levels down with the codepage of %s',
		(_, fixture: MessageFixture) => {
			const kept = requireValue(
				new MSG(buildMessageFile(fixture)).chain.messages[1]?.attachments[0],
			)

			expect(new MSG(kept.bytes).fields?.subject).toBe('Привет')
		},
	)

	it('writes no codepage that only the encoding option supplies', () => {
		const bytes = buildMessageFile({
			attachments: [embedMessage({ streams: [[PROPERTY_TAGS.subjectString8, cyrillic]] })],
		})
		const standalone = new MSG(new MSG(bytes, { encoding: 'windows-1251' }).attachment(0).bytes)
			.fields

		expect(standalone?.messageCodepage).toBeUndefined()
		expect(standalone?.subject).toBe('Ïðèâåò')
	})

	it('burns the whole file with no codepage added to an embedded message', () => {
		const reparsed = new MSG(new MSG(codepage1251).burn())

		expect(reparsed.fields?.attachments?.[1]?.nested?.messageCodepage).toBeUndefined()
		expect(reparsed.chain.messages.map((message) => message.subject)).toEqual([
			'Привет',
			'Привет',
			'оПХБЕР',
		])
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

	// the 15-bit index 32767 names the last GUID of 32765, after PS_MAPI and PS_PUBLIC_STRINGS at 1 and 2
	it('resolves a named property whose entry names the last GUID a 15-bit index reaches', () => {
		const guids = new Uint8Array(32_765 * 16)
		guids.set(encodeMicrosoftUUID(PSETID_APPOINTMENT), guids.length - 16)
		const entries = new Uint8Array(8)
		const view = new DataView(entries.buffer)
		view.setUint32(0, 0x820d, true)
		view.setUint16(4, 32_767 << 1, true)
		const fields = new MSG(
			buildMessageFile({
				properties: [[0x80000040, encodeFileTimeValue(new Date('2026-12-01T10:00:00Z'))]],
				nodes: [
					{
						name: '__nameid_version1.0',
						children: [
							{ name: '__substg1.0_00020102', bytes: guids },
							{ name: '__substg1.0_00030102', bytes: entries },
							{ name: '__substg1.0_00040102', bytes: new Uint8Array(0) },
						],
					},
				],
			}),
		).fields

		expect(fields?.appointmentStart).toBe(new Date('2026-12-01T10:00:00Z').toUTCString())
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

describe('MSG — property stream records', () => {
	const cyrillic = Uint8Array.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2])
	const messageFlags = 0x0e070003

	it('keys a fixed-size field by the last record that repeats its tag', () => {
		const fields = new MSG(
			buildMessageFile({
				properties: [
					[messageFlags, encodeFixedValue(1)],
					[messageFlags, encodeFixedValue(2)],
				],
			}),
		).fields

		expect(fields?.messageFlags).toBe(2)
	})

	it('keys a field by its value stream over a property record of the same name', () => {
		const fields = new MSG(
			buildMessageFile({
				properties: [[messageFlags, encodeFixedValue(1)]],
				streams: [[messageFlags, encodeFixedValue(9)]],
			}),
		).fields

		expect(fields?.messageFlags).toBe(9)
	})

	it('decodes PT_STRING8 values in the first messageCodepage record and keys the field by the last', () => {
		const fields = new MSG(
			buildMessageFile({
				properties: [
					[PROPERTY_TAGS.messageCodepage, encodeFixedValue(1251)],
					[PROPERTY_TAGS.messageCodepage, encodeFixedValue(1252)],
				],
				streams: [[PROPERTY_TAGS.subjectString8, cyrillic]],
			}),
		).fields

		expect(fields?.subject).toBe('Привет')
		expect(fields?.messageCodepage).toBe(1252)
	})

	it('marks an attachment embedded for an attachMethod record of 5 that a later record of 6 follows', () => {
		const attachment = new MSG(
			buildMessageFile({
				attachments: [
					{
						properties: [
							[PROPERTY_TAGS.attachMethod, encodeFixedValue(5)],
							[PROPERTY_TAGS.attachMethod, encodeFixedValue(6)],
						],
						object: { nodes: [{ name: 'Contents', bytes: asciiBytes('ole stream') }] },
					},
				],
			}),
		).fields?.attachments?.[0]

		expect(attachment?.embedded).toBe(true)
	})

	it('reads no record after the first zero tag', () => {
		const fields = new MSG(
			buildMessageFile({
				properties: [
					[messageFlags, encodeFixedValue(7)],
					[0, encodeFixedValue(0)],
					[PROPERTY_TAGS.messageCodepage, encodeFixedValue(1251)],
				],
				streams: [[PROPERTY_TAGS.subjectString8, cyrillic]],
			}),
		).fields

		expect(fields?.messageFlags).toBe(7)
		expect(fields?.messageCodepage).toBeUndefined()
		expect(fields?.subject).toBe('Ïðèâåò')
	})

	it('keys a named property by the last name-id entry that names its property index', () => {
		const entries = new Uint8Array(16)
		const view = new DataView(entries.buffer)
		for (const [index, lid] of [0x820d, 0x820e].entries()) {
			view.setUint32(index * 8, lid, true)
			view.setUint16(index * 8 + 4, 3 << 1, true)
		}
		const storage = buildNameStorage([{ set: PSETID_APPOINTMENT, lid: 0x820d }])
		const fields = new MSG(
			buildMessageFile({
				properties: [[0x80000040, encodeFileTimeValue(new Date('2026-12-01T10:00:00Z'))]],
				nodes: [
					{
						name: storage.name,
						children: (storage.children ?? []).map((node) =>
							node.name === '__substg1.0_00030102' ? { name: node.name, bytes: entries } : node,
						),
					},
				],
			}),
		).fields

		expect(fields?.appointmentStart).toBeUndefined()
		expect(
			fields?.appointmentEnd === undefined
				? undefined
				: new Date(fields.appointmentEnd).toISOString(),
		).toBe('2026-12-01T10:00:00.000Z')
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

describe('MSG — a directory chain that names more sectors than the file has', () => {
	it('throws MSGError CYCLE with the file sector count as its limit for a chain of distinct sectors past that count', () => {
		const thrown = captureError(
			() =>
				new MSG(
					buildChainFile([
						[0, 1],
						[1, 2],
					]),
				),
		)

		expect(isMSGError(thrown) ? [thrown.code, thrown.context] : thrown).toEqual([
			'CYCLE',
			{ limit: 2 },
		])
	})

	it('throws MSGError MALFORMED naming the sector for a chain that links past the file within that count', () => {
		const thrown = captureError(() => new MSG(buildChainFile([[0, 2]])))

		expect(isMSGError(thrown) ? [thrown.code, thrown.context] : thrown).toEqual([
			'MALFORMED',
			{ sector: 2, totalSectors: 2 },
		])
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

// === Sector ownership: each sector and mini sector belongs to one chain of exactly the length its size needs

describe('MSG — sector ownership', () => {
	it('throws MSGError MALFORMED at construction for Contents streams that declare more bytes than the file holds', () => {
		const bytes = buildMessageFile({
			attachments: [
				{
					properties: [[PROPERTY_TAGS.attachMethod, encodeFixedValue(6)]],
					object: {
						nodes: [
							{ name: 'Contents', bytes: asciiBytes('ole') },
							{ name: 'CompObj', bytes: asciiBytes('obj') },
						],
					},
				},
			],
		})
		const copy = new Uint8Array(bytes)
		const view = new DataView(copy.buffer)
		for (const name of ['Contents', 'CompObj']) {
			const entry = Buffer.from(copy).indexOf(Buffer.from(name, 'utf16le'))
			view.setInt32(entry + MSG_PROP_SIZE_OFFSET, 0x7ffffe00, true)
		}

		const thrown = captureError(() => new MSG(copy))
		expect(isMSGError(thrown) && thrown.code).toBe('MALFORMED')
		expect(isMSGError(thrown) && thrown.context?.size).toBe(0x7ffffe00)
	})

	it('throws MSGError MALFORMED for attachment streams that name one shared sector chain', () => {
		const html = Uint8Array.from({ length: 5000 }, (_, index) => index % 251)
		const bytes = buildMessageFile({
			attachments: [
				{ streams: [[0x10130102, html]] },
				{ streams: [[0x10130102, html]] },
				{ streams: [[0x10130102, html]] },
			],
		})
		const name = Buffer.from('__substg1.0_10130102', 'utf16le')
		const entries = Array.from({ length: bytes.length / 128 }, (_, index) => index * 128).filter(
			(offset) => name.equals(bytes.subarray(offset, offset + name.length)),
		)
		const copy = new Uint8Array(bytes)
		const view = new DataView(copy.buffer)
		const start = view.getInt32((entries[0] ?? 0) + MSG_PROP_START_BLOCK_OFFSET, true)
		for (const entry of entries.slice(1)) {
			view.setInt32(entry + MSG_PROP_START_BLOCK_OFFSET, start, true)
		}

		const thrown = captureError(() => new MSG(copy))
		expect(entries).toHaveLength(3)
		expect(isMSGError(thrown) && thrown.code).toBe('MALFORMED')
		expect(isMSGError(thrown) && thrown.context?.sector).toBe(start)
	})

	it('throws MSGError MALFORMED for one-byte streams that start at the first mini sector of another stream chain', () => {
		const bytes = buildMessageFile({
			streams: [[PROPERTY_TAGS.body, encodeUnicodeValue('x'.repeat(1500))]],
			attachments: [
				{ streams: [[PROPERTY_TAGS.fileName, Uint8Array.of(0x41)]] },
				{ streams: [[PROPERTY_TAGS.fileName, Uint8Array.of(0x42)]] },
			],
		})
		const name = Buffer.from('__substg1.0_3707001F', 'utf16le')
		const entries = Array.from({ length: bytes.length / 128 }, (_, index) => index * 128).filter(
			(offset) => name.equals(bytes.subarray(offset, offset + name.length)),
		)
		const copy = new Uint8Array(bytes)
		const view = new DataView(copy.buffer)
		const body = Buffer.from(copy).indexOf(Buffer.from('__substg1.0_1000001F', 'utf16le'))
		const start = view.getInt32(body + MSG_PROP_START_BLOCK_OFFSET, true)
		for (const entry of entries) view.setInt32(entry + MSG_PROP_START_BLOCK_OFFSET, start, true)

		const thrown = captureError(() => new MSG(copy))
		expect(entries).toHaveLength(2)
		expect(isMSGError(thrown) && thrown.code).toBe('MALFORMED')
		expect(isMSGError(thrown) && thrown.context?.mini).toBe(true)
	})

	it('reads a one-byte stream whose mini-FAT link past the one sector its size needs points back at itself', () => {
		const bytes = buildMessageFile({ streams: [[PROPERTY_TAGS.subjectString8, asciiBytes('A')]] })
		const copy = new Uint8Array(bytes)
		const view = new DataView(copy.buffer)
		const entry = Buffer.from(copy).indexOf(Buffer.from('__substg1.0_0037001E', 'utf16le'))
		const mini = view.getInt32(entry + MSG_PROP_START_BLOCK_OFFSET, true)
		const table = (view.getInt32(MSG_HEADER_SBAT_START_OFFSET, true) + 1) * MSG_SECTOR_SIZE
		view.setInt32(table + mini * 4, mini, true)

		expect(new MSG(copy).fields?.subject).toBe('A')
	})

	it('reads one-sector small streams without the mini-FAT, so a mini-FAT sector outside the file goes unread', () => {
		const bytes = buildMessageFile({ streams: [[PROPERTY_TAGS.subjectString8, asciiBytes('A')]] })
		const copy = new Uint8Array(bytes)
		new DataView(copy.buffer).setInt32(MSG_HEADER_SBAT_START_OFFSET, 0x7fff0, true)

		expect(new MSG(copy).fields?.subject).toBe('A')
	})

	it('throws MSGError CYCLE for a data stream whose big-block chain revisits its own sector', () => {
		const bytes = buildMessageFile({
			streams: [[PROPERTY_TAGS.body, encodeUnicodeValue('x'.repeat(3000))]],
		})
		const copy = new Uint8Array(bytes)
		const view = new DataView(copy.buffer)
		const entry = Buffer.from(copy).indexOf(Buffer.from('__substg1.0_1000001F', 'utf16le'))
		const sector = view.getInt32(entry + MSG_PROP_START_BLOCK_OFFSET, true)
		const fat = (view.getInt32(MSG_HEADER_BAT_START_OFFSET, true) + 1) * MSG_SECTOR_SIZE
		view.setInt32(fat + sector * 4, sector, true)

		const thrown = captureError(() => new MSG(copy))
		expect(sector).toBeLessThan(MSG_SECTOR_SIZE / 4)
		expect(isMSGError(thrown) && thrown.code).toBe('CYCLE')
	})

	it.each([
		['ends', MSG_END_OF_CHAIN],
		['falls outside the FAT', 0x7fff],
	])(
		'throws MSGError MALFORMED for a big-block chain that %s before the sectors its size needs',
		(_, link) => {
			const bytes = buildMessageFile({
				streams: [[PROPERTY_TAGS.body, encodeUnicodeValue('x'.repeat(3000))]],
			})
			const copy = new Uint8Array(bytes)
			const view = new DataView(copy.buffer)
			const entry = Buffer.from(copy).indexOf(Buffer.from('__substg1.0_1000001F', 'utf16le'))
			const sector = view.getInt32(entry + MSG_PROP_START_BLOCK_OFFSET, true)
			const fat = (view.getInt32(MSG_HEADER_BAT_START_OFFSET, true) + 1) * MSG_SECTOR_SIZE
			view.setInt32(fat + sector * 4, link, true)

			const thrown = captureError(() => new MSG(copy))
			expect(isMSGError(thrown) && thrown.code).toBe('MALFORMED')
		},
	)

	it.each([
		['ends', MSG_END_OF_CHAIN],
		['falls outside the mini-FAT', 0x7fff],
	])(
		'throws MSGError MALFORMED for a mini-FAT chain that %s before the mini sectors its size needs',
		(_, link) => {
			const bytes = buildMessageFile({
				streams: [[PROPERTY_TAGS.subjectString8, asciiBytes('y'.repeat(100))]],
			})
			const copy = new Uint8Array(bytes)
			const view = new DataView(copy.buffer)
			const entry = Buffer.from(copy).indexOf(Buffer.from('__substg1.0_0037001E', 'utf16le'))
			const mini = view.getInt32(entry + MSG_PROP_START_BLOCK_OFFSET, true)
			const table = (view.getInt32(MSG_HEADER_SBAT_START_OFFSET, true) + 1) * MSG_SECTOR_SIZE
			view.setInt32(table + mini * 4, link, true)

			const thrown = captureError(() => new MSG(copy))
			expect(isMSGError(thrown) && thrown.code).toBe('MALFORMED')
		},
	)

	it('throws MSGError MALFORMED for a root entry whose mini-stream container chain is shorter than its size', () => {
		const bytes = buildCompoundFile([
			{ name: '__substg1.0_0037001F', bytes: encodeUnicodeValue('Built') },
		])
		const copy = new Uint8Array(bytes)
		const view = new DataView(copy.buffer)
		const root = (view.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true) + 1) * MSG_SECTOR_SIZE
		view.setInt32(root + MSG_PROP_SIZE_OFFSET, 3 * MSG_SECTOR_SIZE, true)

		const thrown = captureError(() => new MSG(copy))
		expect(isMSGError(thrown) && thrown.code).toBe('MALFORMED')
	})

	it('throws MSGError MALFORMED naming the root for a stream that starts in the mini-stream container', () => {
		const bytes = buildMessageFile({
			streams: [
				[PROPERTY_TAGS.subject, encodeUnicodeValue('Small')],
				[PROPERTY_TAGS.body, encodeUnicodeValue('x'.repeat(3000))],
			],
		})
		const copy = new Uint8Array(bytes)
		const view = new DataView(copy.buffer)
		const root = (view.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true) + 1) * MSG_SECTOR_SIZE
		const body = Buffer.from(copy).indexOf(Buffer.from('__substg1.0_1000001F', 'utf16le'))
		const container = view.getInt32(root + MSG_PROP_START_BLOCK_OFFSET, true)
		view.setInt32(body + MSG_PROP_START_BLOCK_OFFSET, container, true)

		const thrown = captureError(() => new MSG(copy))
		expect(isMSGError(thrown) && thrown.code).toBe('MALFORMED')
		expect(isMSGError(thrown) && thrown.context?.owner).toBe(0)
	})

	it('claims no sector for a stream entry the directory tree does not reach', () => {
		const bytes = buildMessageFile({
			streams: [[PROPERTY_TAGS.subjectString8, asciiBytes('Reached')]],
		})
		const copy = new Uint8Array(bytes)
		const view = new DataView(copy.buffer)
		const directory = (view.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true) + 1) * MSG_SECTOR_SIZE
		const slot =
			Array.from({ length: MSG_SECTOR_SIZE / 128 }, (_, index) => directory + index * 128).find(
				(offset) => copy[offset + MSG_PROP_CATEGORY_OFFSET] === 0,
			) ?? -1
		copy[slot + MSG_PROP_CATEGORY_OFFSET] = MSG_CATEGORY_DOCUMENT
		view.setInt32(slot + MSG_PROP_START_BLOCK_OFFSET, 0, true)
		view.setInt32(slot + MSG_PROP_SIZE_OFFSET, copy.length + 1, true)

		expect(slot).toBeGreaterThan(directory)
		expect(new MSG(copy).fields?.subject).toBe('Reached')
	})

	it('claims no sector for the start and size a storage entry carries', () => {
		const bytes = buildMessageFile({
			attachments: [{ streams: [[PROPERTY_TAGS.fileName, encodeUnicodeValue('a.txt')]] }],
		})
		const copy = new Uint8Array(bytes)
		const view = new DataView(copy.buffer)
		const storage = Buffer.from(copy).indexOf(
			Buffer.from('__attach_version1.0_#00000000', 'utf16le'),
		)
		const stream = Buffer.from(copy).indexOf(Buffer.from('__substg1.0_3707001F', 'utf16le'))
		view.setInt32(
			storage + MSG_PROP_START_BLOCK_OFFSET,
			view.getInt32(stream + MSG_PROP_START_BLOCK_OFFSET, true),
			true,
		)
		view.setInt32(storage + MSG_PROP_SIZE_OFFSET, 64, true)

		expect(new MSG(copy).fields?.attachments?.map((attachment) => attachment.fileName)).toEqual([
			'a.txt',
		])
	})

	it('throws MSGError MALFORMED for a reached zero-length stream whose size field holds 0x80000000', () => {
		const copy = new Uint8Array(buildBurnFile({ embeddings: 1, named: 0, empty: 1 }))
		const entry = Buffer.from(copy).indexOf(Buffer.from('__substg1.0_10000102', 'utf16le'))
		new DataView(copy.buffer).setUint32(entry + MSG_PROP_SIZE_OFFSET, 0x80000000, true)

		const thrown = captureError(() => new MSG(copy))
		expect(entry % 128).toBe(0)
		expect(isMSGError(thrown) ? [thrown.code, thrown.context?.size] : thrown).toEqual([
			'MALFORMED',
			2147483648,
		])
	})

	it('throws MSGError MALFORMED naming the root for a root entry whose size field holds 0x80000000', () => {
		const copy = new Uint8Array(
			buildCompoundFile([{ name: '__substg1.0_0037001F', bytes: encodeUnicodeValue('Built') }]),
		)
		const view = new DataView(copy.buffer)
		const root = (view.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true) + 1) * MSG_SECTOR_SIZE
		view.setUint32(root + MSG_PROP_SIZE_OFFSET, 0x80000000, true)

		const thrown = captureError(() => new MSG(copy))
		expect(
			isMSGError(thrown) ? [thrown.code, thrown.context?.index, thrown.context?.size] : thrown,
		).toEqual(['MALFORMED', 0, 2147483648])
	})

	it('parses a storage entry whose size field holds 0x80000000 to the fields of the intact file', () => {
		const bytes = buildMessageFile({
			attachments: [{ streams: [[PROPERTY_TAGS.fileName, encodeUnicodeValue('a.txt')]] }],
		})
		const copy = new Uint8Array(bytes)
		const storage = Buffer.from(copy).indexOf(
			Buffer.from('__attach_version1.0_#00000000', 'utf16le'),
		)
		new DataView(copy.buffer).setUint32(storage + MSG_PROP_SIZE_OFFSET, 0x80000000, true)

		expect(storage % 128).toBe(0)
		expect(new MSG(copy).fields).toEqual(new MSG(bytes).fields)
	})

	it('parses a stream entry the directory tree does not reach whose size field holds 0x80000000 to the fields of the intact file', () => {
		const bytes = buildMessageFile({
			streams: [[PROPERTY_TAGS.subjectString8, asciiBytes('Reached')]],
		})
		const copy = new Uint8Array(bytes)
		const view = new DataView(copy.buffer)
		const directory = (view.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true) + 1) * MSG_SECTOR_SIZE
		const slot =
			Array.from({ length: MSG_SECTOR_SIZE / 128 }, (_, index) => directory + index * 128).find(
				(offset) => copy[offset + MSG_PROP_CATEGORY_OFFSET] === 0,
			) ?? -1
		copy[slot + MSG_PROP_CATEGORY_OFFSET] = MSG_CATEGORY_DOCUMENT
		view.setInt32(slot + MSG_PROP_START_BLOCK_OFFSET, 0, true)
		view.setUint32(slot + MSG_PROP_SIZE_OFFSET, 0x80000000, true)

		expect(slot).toBeGreaterThan(directory)
		expect(new MSG(copy).fields).toEqual(new MSG(bytes).fields)
	})

	it('reads the small streams of a file whose header names sector 0 as the mini-FAT start', () => {
		const bytes = buildCompoundFile([
			{ name: '__substg1.0_0037001F', bytes: encodeUnicodeValue('Built') },
		])
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
		// the directory and the mini-FAT each hold one sector, so trading their places leaves the FAT as it is
		const swapped = Uint8Array.from(bytes, (byte, offset) =>
			offset >= MSG_SECTOR_SIZE && offset < 2 * MSG_SECTOR_SIZE
				? (bytes[offset + MSG_SECTOR_SIZE] ?? 0)
				: offset >= 2 * MSG_SECTOR_SIZE && offset < 3 * MSG_SECTOR_SIZE
					? (bytes[offset - MSG_SECTOR_SIZE] ?? 0)
					: byte,
		)
		const moved = patchBytes(swapped, [
			[MSG_HEADER_PROPERTY_START_OFFSET, 1],
			[MSG_HEADER_SBAT_START_OFFSET, 0],
		])

		expect([
			view.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true),
			view.getInt32(MSG_HEADER_SBAT_START_OFFSET, true),
		]).toEqual([0, 1])
		expect(new MSG(moved).fields?.subject).toBe('Built')
	})
})

// test.msg's attachment data stream holds 122,784 bytes, so its last link needs 416 bytes of sector 279
describe('MSG — the bytes each claimed link needs', () => {
	it.each([
		['none of the bytes', 416],
		['all but one of the bytes', 1],
	])(
		'throws MSGError MALFORMED at construction for a stream whose last link names a sector the file holds %s of',
		(_, short) => {
			const bytes = readFixture('test.msg')
			const moved = moveStreamTail(bytes, '__substg1.0_37010102')

			const thrown = captureError(() => new MSG(moved.subarray(0, moved.length - short)))
			expect(moved.length - bytes.length).toBe(416)
			expect(
				isMSGError(thrown) ? [thrown.code, thrown.context?.sector, thrown.context?.link] : thrown,
			).toEqual(['MALFORMED', 279, 239])
		},
	)

	it('throws MSGError MALFORMED at construction naming the root for a file cut one byte short of the mini-stream container its size needs', () => {
		const bytes = readFixture('test.msg')
		const view = new DataView(bytes.buffer)
		const root = (view.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true) + 1) * MSG_SECTOR_SIZE
		const size = view.getUint32(root + MSG_PROP_SIZE_OFFSET, true)
		// the last sector of test.msg holds the last link of the root's mini-stream container
		const end = bytes.length - MSG_SECTOR_SIZE + (size % MSG_SECTOR_SIZE)

		const thrown = captureError(() => new MSG(bytes.subarray(0, end - 1)))
		expect(size % MSG_SECTOR_SIZE).toBe(256)
		expect(
			isMSGError(thrown) ? [thrown.code, thrown.context?.index, thrown.context?.link] : thrown,
		).toEqual(['MALFORMED', 0, Math.ceil(size / MSG_SECTOR_SIZE) - 1])
	})

	it('parses files cut inside their last sector after the last byte each stream needs to the fields, attachment, and burn of the intact file', () => {
		const bytes = readFixture('test.msg')
		const view = new DataView(bytes.buffer)
		const root = (view.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true) + 1) * MSG_SECTOR_SIZE
		const end =
			bytes.length -
			MSG_SECTOR_SIZE +
			(view.getUint32(root + MSG_PROP_SIZE_OFFSET, true) % MSG_SECTOR_SIZE)
		const intact = new MSG(bytes)
		const expected = {
			success: true,
			value: [intact.fields, intact.chain, intact.attachment(0), intact.burn()],
		}

		const readings = [moveStreamTail(bytes, '__substg1.0_37010102'), bytes.subarray(0, end)].map(
			(input) =>
				attempt(() => {
					const parsed = new MSG(input)
					return [parsed.fields, parsed.chain, parsed.attachment(0), parsed.burn()]
				}),
		)
		expect(readings).toEqual([expected, expected])
	})

	it.each([
		['inside the container sector, past the root entry size', 2],
		['in a container sector past the root entry chain', 8],
	])(
		'throws MSGError MALFORMED at construction for a mini stream whose link lies %s',
		(_, sector) => {
			const bytes = buildMessageFile({
				streams: [[PROPERTY_TAGS.subjectString8, asciiBytes('A')]],
			})
			const copy = new Uint8Array(bytes)
			const view = new DataView(copy.buffer)
			const root = (view.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true) + 1) * MSG_SECTOR_SIZE
			const entry = Buffer.from(copy).indexOf(Buffer.from('__substg1.0_0037001E', 'utf16le'))
			view.setInt32(entry + MSG_PROP_START_BLOCK_OFFSET, sector, true)

			const thrown = captureError(() => new MSG(copy))
			expect(view.getUint32(root + MSG_PROP_SIZE_OFFSET, true)).toBe(128)
			expect(
				isMSGError(thrown) ? [thrown.code, thrown.context?.sector, thrown.context?.mini] : thrown,
			).toEqual(['MALFORMED', sector, true])
		},
	)

	// 8424 is the furthest byte the mini links of test.msg need, short of its 8448-byte root size
	it('parses a file whose root entry size ends at the furthest byte its mini links need to the fields of the intact file', () => {
		const bytes = readFixture('test.msg')
		const copy = new Uint8Array(bytes)
		const view = new DataView(copy.buffer)
		const root = (view.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true) + 1) * MSG_SECTOR_SIZE
		const size = view.getUint32(root + MSG_PROP_SIZE_OFFSET, true)
		view.setUint32(root + MSG_PROP_SIZE_OFFSET, 8424, true)

		expect(size).toBe(8448)
		expect(attempt(() => new MSG(copy).fields)).toEqual({
			success: true,
			value: new MSG(bytes).fields,
		})
	})

	it('throws MSGError MALFORMED at construction for a root entry size one byte short of the furthest byte its mini links need', () => {
		const copy = readFixture('test.msg')
		const view = new DataView(copy.buffer)
		const root = (view.getInt32(MSG_HEADER_PROPERTY_START_OFFSET, true) + 1) * MSG_SECTOR_SIZE
		view.setUint32(root + MSG_PROP_SIZE_OFFSET, 8423, true)

		const thrown = captureError(() => new MSG(copy))
		expect(isMSGError(thrown) ? [thrown.code, thrown.context?.mini] : thrown).toEqual([
			'MALFORMED',
			true,
		])
	})
})

// `Archive` and `Mirror` are storages under the root; a test rewrites a child pointer to share one tree
describe('MSG — a directory tree that reaches an entry twice', () => {
	it('throws MSGError CYCLE naming the shared entry for storages whose child pointers name one tree of zero-length streams', () => {
		const copy = new Uint8Array(
			buildCompoundFile([
				{ name: '__substg1.0_0037001F', bytes: encodeUnicodeValue('Shared') },
				{
					name: 'Archive',
					children: ['Ledger', 'Minutes', 'Roster'].map((name) => ({
						name,
						bytes: new Uint8Array(0),
					})),
				},
				{ name: 'Mirror', children: [] },
			]),
		)
		const view = new DataView(copy.buffer)
		const archive = Buffer.from(copy).indexOf(Buffer.from('Archive\0', 'utf16le'))
		const mirror = Buffer.from(copy).indexOf(Buffer.from('Mirror\0', 'utf16le'))
		const shared = view.getInt32(archive + MSG_PROP_CHILD_PROPERTY_OFFSET, true)
		view.setInt32(mirror + MSG_PROP_CHILD_PROPERTY_OFFSET, shared, true)

		const thrown = captureError(() => new MSG(copy))
		expect([archive % 128, mirror % 128, shared > 0]).toEqual([0, 0, true])
		expect(isMSGError(thrown) ? [thrown.code, thrown.context?.index] : thrown).toEqual([
			'CYCLE',
			shared,
		])
	})

	it('throws MSGError CYCLE naming the root for a storage whose child pointer names entry 0', () => {
		const copy = new Uint8Array(
			buildCompoundFile([
				{ name: '__substg1.0_0037001F', bytes: encodeUnicodeValue('Root child') },
				{ name: 'Archive', children: [] },
			]),
		)
		const archive = Buffer.from(copy).indexOf(Buffer.from('Archive\0', 'utf16le'))
		new DataView(copy.buffer).setInt32(archive + MSG_PROP_CHILD_PROPERTY_OFFSET, 0, true)

		const thrown = captureError(() => new MSG(copy))
		expect(archive % 128).toBe(0)
		expect(isMSGError(thrown) ? [thrown.code, thrown.context?.index] : thrown).toEqual(['CYCLE', 0])
	})

	it('throws MSGError CYCLE for a stream of positive size that two storages reach', () => {
		const copy = new Uint8Array(
			buildCompoundFile([
				{ name: '__substg1.0_0037001F', bytes: encodeUnicodeValue('Shared') },
				{ name: 'Archive', children: [{ name: 'Ledger', bytes: new Uint8Array(5000).fill(0x41) }] },
				{ name: 'Mirror', children: [] },
			]),
		)
		const view = new DataView(copy.buffer)
		const archive = Buffer.from(copy).indexOf(Buffer.from('Archive\0', 'utf16le'))
		const mirror = Buffer.from(copy).indexOf(Buffer.from('Mirror\0', 'utf16le'))
		const shared = view.getInt32(archive + MSG_PROP_CHILD_PROPERTY_OFFSET, true)
		view.setInt32(mirror + MSG_PROP_CHILD_PROPERTY_OFFSET, shared, true)

		const thrown = captureError(() => new MSG(copy))
		expect([archive % 128, mirror % 128]).toEqual([0, 0])
		expect(isMSGError(thrown) ? [thrown.code, thrown.context?.index] : thrown).toEqual([
			'CYCLE',
			shared,
		])
	})

	it('still parses two storages whose child pointers name one index past the directory', () => {
		const copy = new Uint8Array(
			buildCompoundFile([
				{ name: '__substg1.0_0037001F', bytes: encodeUnicodeValue('Shared') },
				{ name: 'Archive', children: [] },
				{ name: 'Mirror', children: [] },
			]),
		)
		const view = new DataView(copy.buffer)
		const archive = Buffer.from(copy).indexOf(Buffer.from('Archive\0', 'utf16le'))
		const mirror = Buffer.from(copy).indexOf(Buffer.from('Mirror\0', 'utf16le'))
		view.setInt32(archive + MSG_PROP_CHILD_PROPERTY_OFFSET, 9999, true)
		view.setInt32(mirror + MSG_PROP_CHILD_PROPERTY_OFFSET, 9999, true)

		expect([archive % 128, mirror % 128, copy.length / 128 < 9999]).toEqual([0, 0, true])
		expect(new MSG(copy).fields?.subject).toBe('Shared')
	})

	// in test.msg, `__substg1.0_00020102` is a leaf of the `__nameid_version1.0` sibling tree
	it.each([
		['an index past the directory', 9999],
		['a negative index other than -1', -2],
	])(
		'parses test.msg with the intact fields and tree for a storage sibling tree that names %s twice',
		(_label, index) => {
			const intact = readFixture('test.msg')
			const copy = readFixture('test.msg')
			const view = new DataView(copy.buffer)
			const leaf = Buffer.from(copy).indexOf(Buffer.from('__substg1.0_00020102\0', 'utf16le'))
			const fields = [MSG_PROP_PREVIOUS_PROPERTY_OFFSET, MSG_PROP_NEXT_PROPERTY_OFFSET]
			const links = fields.map((field) => view.getInt32(leaf + field, true))
			for (const field of fields) view.setInt32(leaf + field, index, true)

			const msg = new MSG(copy)
			expect([leaf % 128, links, copy.length / 128 < 9999]).toEqual([0, [-1, -1], true])
			expect(msg.fields).toEqual(new MSG(intact).fields)
			expect(msg.burn()).toEqual(new MSG(intact).burn())
		},
	)

	it('throws MSGError CYCLE naming the sibling chain for a directory entry that one storage sibling tree names twice', () => {
		const copy = readFixture('test.msg')
		const view = new DataView(copy.buffer)
		const storage = Buffer.from(copy).indexOf(Buffer.from('__nameid_version1.0\0', 'utf16le'))
		const leaf = Buffer.from(copy).indexOf(Buffer.from('__substg1.0_00020102\0', 'utf16le'))
		const root = view.getInt32(storage + MSG_PROP_CHILD_PROPERTY_OFFSET, true)
		const next = view.getInt32(leaf + MSG_PROP_NEXT_PROPERTY_OFFSET, true)
		view.setInt32(leaf + MSG_PROP_NEXT_PROPERTY_OFFSET, root, true)

		const thrown = captureError(() => new MSG(copy))
		expect([storage % 128, leaf % 128, next, root > 0]).toEqual([0, 0, -1, true])
		expect(
			isMSGError(thrown) ? [thrown.code, thrown.context?.index, thrown.message] : thrown,
		).toEqual(['CYCLE', root, `Directory sibling chain revisits property index ${root}`])
	})
})

describe('MSG — child order', () => {
	it('lists attachments in name order for a directory tree that walks #00000001 first, as burn() writes them', () => {
		const bytes = buildMessageFile({
			attachments: [
				{ streams: [[PROPERTY_TAGS.fileName, encodeUnicodeValue('first.txt')]] },
				{ streams: [[PROPERTY_TAGS.fileName, encodeUnicodeValue('second.txt')]] },
			],
		})
		const [zero, one] = ['__attach_version1.0_#00000000', '__attach_version1.0_#00000001'].map(
			(name) => Buffer.from(bytes).indexOf(Buffer.from(name, 'utf16le')),
		)
		// trading the last digit of the two names leaves the tree's in-order walk meeting #00000001 first
		const swapped = patchBytes(bytes, [
			[(zero ?? 0) + 56, 0x31],
			[(one ?? 0) + 56, 0x30],
		])
		const msg = new MSG(swapped)
		const order = msg.fields?.attachments?.map((attachment) => attachment.fileName)

		expect(order).toEqual(['second.txt', 'first.txt'])
		expect(
			new MSG(msg.burn()).fields?.attachments?.map((attachment) => attachment.fileName),
		).toEqual(order)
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

			expect(matchesMSG(burned)).toBe(true)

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

	it('throws MSGError MALFORMED for a truncated CFB passed directly without hints', () => {
		const truncated = readFixture('test.msg').slice(0, 200)
		const thrown = captureError(() => new MSG(truncated))

		expect(isMSGError(thrown) && thrown.code).toBe('MALFORMED')
	})

	it('sniffs an unnamed EML byte payload without name or mime hints', () => {
		const bytes = asciiBytes('From: alice@example.test\r\nSubject: Sniffed\r\n\r\nBody text')
		const msg = new MSG({ bytes })

		expect(msg.chain.format).toBe('eml')
		expect(msg.chain.messages[0]?.subject).toBe('Sniffed')
		expect(msg.chain.messages[0]?.text).toBe('Body text')
	})

	it('refuses a non-MAPI CFB payload via descriptor sniff with UNSUPPORTED', () => {
		const docCfb = burnCFB([
			{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, children: [1], length: 0 },
			{ name: 'WordDocument', category: MSG_CATEGORY_DOCUMENT, length: 0 },
		])
		const thrown = captureError(() => new MSG({ bytes: docCfb, name: 'unnamed.bin' }))

		expect(isMSGError(thrown) && thrown.code).toBe('UNSUPPORTED')
	})

	// 0x0C1A001E and 0x0C1F001E hold PidTagSenderName and PidTagSenderEmailAddress as PT_STRING8
	it('throws MSGError RANGE for a sender whose formatted address passes HOST_MAX_STRING_LENGTH, through new MSG and createMSG', () => {
		const bytes = buildMessageFile({
			streams: [
				[0x0c1a001e, new Uint8Array(HOST_MAX_STRING_LENGTH - 2).fill(0x61)],
				[0x0c1f001e, asciiBytes('x')],
			],
		})
		const thrown = captureError(() => new MSG(bytes))
		const result = createMSG(bytes)

		expect(isMSGError(thrown) ? [thrown.code, thrown.context] : thrown).toEqual([
			'RANGE',
			{ length: HOST_MAX_STRING_LENGTH + 2, max: HOST_MAX_STRING_LENGTH },
		])
		expect(result.success ? 'parsed' : isMSGError(result.error) && result.error.code).toBe('RANGE')
	}, 60_000)
})

// === detached input and attachment ownership

// a transfer moves the buffer to a clone, so the input's own buffer is detached afterwards
describe('MSG — a detached input buffer is refused with RANGE', () => {
	it.each(['a .msg input', 'an .eml input'])(
		'refuses a transferred %s at construction',
		(title) => {
			const eml = title === 'an .eml input'
			const bytes = eml
				? buildEml([['Subject', 'Detached']], 'Body')
				: readFixture('attachmentFiles.msg')
			structuredClone(bytes.buffer, { transfer: [bytes.buffer] })
			const thrown = captureError(() => new MSG(eml ? { bytes, name: 'message.eml' } : bytes))

			expect(isMSGError(thrown) ? thrown.code : thrown).toBe('RANGE')
		},
	)

	it('refuses a transferred ArrayBuffer input at construction', () => {
		const buffer = toArrayBuffer(readFixture('test.msg'))
		structuredClone(buffer, { transfer: [buffer] })
		const thrown = captureError(() => new MSG(buffer))

		expect(isMSGError(thrown) ? thrown.code : thrown).toBe('RANGE')
	})

	it('refuses attachment(0) and burn() after the input buffer is transferred', () => {
		const bytes = readFixture('attachmentFiles.msg')
		const msg = new MSG(bytes)
		structuredClone(bytes.buffer, { transfer: [bytes.buffer] })
		const attached = captureError(() => msg.attachment(0))
		const burned = captureError(() => msg.burn())

		expect([attached, burned].map((thrown) => isMSGError(thrown) && thrown.code)).toEqual([
			'RANGE',
			'RANGE',
		])
	})

	it('keeps chain readable after the input buffer is transferred', () => {
		const bytes = readFixture('attachmentFiles.msg')
		const msg = new MSG(bytes)
		const count = msg.chain.messages[0]?.attachments.length
		structuredClone(bytes.buffer, { transfer: [bytes.buffer] })

		expect(count).toBeGreaterThan(0)
		expect(msg.chain.messages[0]?.attachments).toHaveLength(count ?? -1)
	})
})

// a resizable buffer shrinks under a live view, which then lies out of bounds without being detached
describe('MSG — an input view outside its resized buffer is refused with RANGE', () => {
	it.each([
		['an .eml input', 'message.eml'],
		['a named .msg input', 'message.msg'],
		['a raw input', undefined],
	])('refuses %s whose Uint8Array view lies wholly outside its buffer', (_, name) => {
		const buffer = new ArrayBuffer(64, { maxByteLength: 64 })
		const bytes = new Uint8Array(buffer, 32, 16)
		buffer.resize(8)
		const thrown = captureError(() => new MSG(name === undefined ? bytes : { bytes, name }))

		expect(isMSGError(thrown) ? thrown.code : thrown).toBe('RANGE')
	})

	it.each([
		['a Uint8Array view whose offset is inside and whose end is outside', 40, false],
		['a Buffer view wholly outside', 8, true],
	])('refuses %s its buffer as an .eml input', (_, size, buffered) => {
		const buffer = new ArrayBuffer(64, { maxByteLength: 64 })
		const bytes = buffered ? Buffer.from(buffer, 32, 16) : new Uint8Array(buffer, 32, 16)
		buffer.resize(size)
		const thrown = captureError(() => new MSG({ bytes, name: 'message.eml' }))

		expect(isMSGError(thrown) ? thrown.code : thrown).toBe('RANGE')
	})

	it.each([
		['an empty view', 0],
		['a length-tracking view', undefined],
	])('parses %s still inside its buffer after a shrink as an .eml input', (_, length) => {
		const buffer = new ArrayBuffer(64, { maxByteLength: 64 })
		const bytes = new Uint8Array(buffer, 32, length)
		buffer.resize(40)

		expect(new MSG({ bytes, name: 'message.eml' }).chain.format).toBe('eml')
	})
})

describe('MSG — an input buffer resized after construction', () => {
	it('refuses attachment(0) and burn() with RANGE after a shrink below the span, and keeps chain unchanged', () => {
		const fixture = readFixture('attachmentFiles.msg')
		const buffer = new ArrayBuffer(fixture.length, { maxByteLength: fixture.length })
		new Uint8Array(buffer).set(fixture)
		const msg = new MSG(new Uint8Array(buffer, 0, fixture.length))
		const before = msg.chain.messages[0]?.attachments.map((attachment) => attachment.bytes.slice())
		buffer.resize(fixture.length - 1)
		const attached = captureError(() => msg.attachment(0))
		const burned = captureError(() => msg.burn())

		expect(before?.length).toBeGreaterThan(0)
		expect([attached, burned].map((thrown) => (isMSGError(thrown) ? thrown.code : thrown))).toEqual(
			['RANGE', 'RANGE'],
		)
		expect(msg.chain.messages[0]?.attachments.map((attachment) => attachment.bytes)).toEqual(before)
	})

	it('returns the bytes attachment(0) and burn() returned before after a growth', () => {
		const fixture = readFixture('attachmentFiles.msg')
		const buffer = new ArrayBuffer(fixture.length, { maxByteLength: 2 * fixture.length })
		new Uint8Array(buffer).set(fixture)
		const msg = new MSG(new Uint8Array(buffer, 0, fixture.length))
		const attached = msg.attachment(0).bytes
		const burned = msg.burn()
		buffer.resize(2 * fixture.length)

		expect(attached.length).toBeGreaterThan(0)
		expect([msg.attachment(0).bytes, msg.burn()]).toEqual([attached, burned])
	})
})

describe('MSG — an input overwritten after construction', () => {
	it('throws MSGError MALFORMED from attachment(0) and burn() after an overwrite makes a chain name a sector the file does not hold', () => {
		const input = readFixture('test.msg')
		const msg = new MSG(input)
		const returned = [attempt(() => msg.attachment(0)), attempt(() => msg.burn())]
		input.set(moveStreamTail(input, '__substg1.0_37010102').subarray(0, input.length))
		const attached = captureError(() => msg.attachment(0))
		const burned = captureError(() => msg.burn())

		expect(returned.map((result) => result.success)).toEqual([true, true])
		expect([attached, burned].map((thrown) => (isMSGError(thrown) ? thrown.code : thrown))).toEqual(
			['MALFORMED', 'MALFORMED'],
		)
	})
})

describe('MSG — each attachment owns its buffer', () => {
	const enclosed = 'From: inner@example.test\r\nSubject: Inner\r\n\r\ninner text'

	it.each(['an .eml chain', 'attachmentFiles.msg', 'msgInMsg.msg'])(
		'gives %s attachments byteOffset 0, a full buffer, and no shared buffer',
		(title) => {
			const eml = title === 'an .eml chain'
			const bytes = eml
				? buildEml(
						[['Content-Type', 'multipart/mixed; boundary="ZZ"']],
						`--ZZ\r\nContent-Type: text/plain\r\n\r\nouter\r\n--ZZ\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="a.bin"\r\n\r\nabc\r\n--ZZ\r\nContent-Type: message/rfc822\r\n\r\n${enclosed}\r\n--ZZ--`,
					)
				: readFixture(title)
			const msg = new MSG(eml ? { bytes, name: 'message.eml' } : bytes)
			const attachments = msg.chain.messages.flatMap((message) => message.attachments)
			const buffers = [...attachments.map((attachment) => attachment.bytes.buffer), bytes.buffer]

			expect(attachments.length).toBeGreaterThan(0)
			expect(attachments.map((attachment) => attachment.bytes.byteOffset)).toEqual(
				attachments.map(() => 0),
			)
			expect(attachments.map((attachment) => attachment.bytes.byteLength)).toEqual(
				attachments.map((attachment) => attachment.bytes.buffer.byteLength),
			)
			expect(new Set(buffers).size).toBe(buffers.length)
		},
	)

	it('keeps an .msg chain unchanged after an overwrite of the input, while attachment(0) reads the overwrite', () => {
		const payload = new Uint8Array(128).fill(0x5a)
		const bytes = buildMessageFile({
			attachments: [{ streams: [[PROPERTY_TAGS.attachData, payload]] }],
		})
		const msg = new MSG(bytes)
		const before = Array.from(msg.chain.messages[0]?.attachments[0]?.bytes ?? [])
		const offset = bytes.findIndex((_, index) =>
			payload.every((value, at) => bytes[index + at] === value),
		)
		bytes.fill(0xa5, offset, offset + payload.length)

		expect(offset).toBeGreaterThan(0)
		expect(before).toEqual(Array.from(payload))
		expect(Array.from(msg.chain.messages[0]?.attachments[0]?.bytes ?? [])).toEqual(before)
		expect(Array.from(msg.attachment(0).bytes)).toEqual(Array.from({ length: 128 }, () => 0xa5))
	})
})

describe('MSG — attachment bytes of an .eml chain nested n levels', () => {
	it.each([2, 4, 8])(
		'holds at most n + 1 times the input and more than n times the innermost message at n = %i',
		(depth) => {
			const innermost = `Subject: Leaf\r\n\r\n${'x'.repeat(2048)}`
			const message = Array.from({ length: depth }).reduce<string>(
				(inner, _, level) =>
					`Content-Type: multipart/mixed; boundary="b${level}"\r\n\r\n--b${level}\r\nContent-Type: message/rfc822\r\n\r\n${inner}\r\n--b${level}--`,
				innermost,
			)
			const bytes = asciiBytes(message)
			const total = new MSG({ bytes, name: 'message.eml' }).chain.messages
				.flatMap((entry) => entry.attachments)
				.reduce((sum, attachment) => sum + attachment.bytes.byteLength, 0)

			expect(total).toBeLessThanOrEqual((depth + 1) * bytes.byteLength)
			expect(total).toBeGreaterThan(depth * innermost.length)
		},
	)
})
