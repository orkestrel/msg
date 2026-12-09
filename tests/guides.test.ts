// The consumer-side guides-parity drop-in: runs `@orkestrel/guide`'s checks against
// this repo's own `guides/README.md` manifest. The constants that follow are this
// package's own, as is the executed section that closes the file.

import type { GuideModule } from '@orkestrel/guide'
import type { EmailMessage, MSGAttachment, MSGBurnerEntry, MSGFieldData } from '@src/core'
import { captureError } from '@orkestrel/test'
import { GuideCommand } from '@orkestrel/guide/server'
import { readInventory } from '@orkestrel/test/server'
import { createVitest } from 'vitest/node'

/** Every fence language this package's guides are allowed to use. */
const FENCE_LANGUAGES: readonly string[] = Object.freeze(['ts'])
/** The fence language whose blocks count as worked examples. */
const EXAMPLE_LANGUAGE = 'ts'
/** The one guide this package sources, whose tagline the README pitch equals. */
const GUIDE_SPEC = 'guides/msg.md'
/** Each import specifier this package's own guides may resolve against. */
const MODULES: Readonly<Record<string, GuideModule>> = Object.freeze({
	'@orkestrel/msg': 'src/core',
	'@src/core': 'src/core',
})
/**
 * Declarations deliberately kept out of the barrel, as `computeSymbolKey` strings.
 *
 * A class that one-class-per-file evicted from its single consumer cannot become a
 * local, so it stays exported without being public. Naming it here is what makes that
 * intentional rather than forgotten — and the assertion that follows it fails when a name
 * here stops being stranded, so the list cannot rot.
 */
const INTERNAL: readonly string[] = Object.freeze([])

await new GuideCommand({
	root: new URL('../', import.meta.url),
	patterns: ['src/**/*.ts', 'tests/**/*.ts', 'guides/*.md', '*.md'],
	modules: MODULES,
	languages: FENCE_LANGUAGES,
	language: EXAMPLE_LANGUAGE,
	reader: readInventory,
	runner: createVitest,
}).execute(async ({ files, report, root, rows }) => {
	const { isRecord, isSuccess } = await import('@orkestrel/contract')
	const { computeSymbolKey, findMissingSymbols } = await import('@orkestrel/guide')
	const { requireValue } = await import('@orkestrel/test')
	const {
		burnCFB,
		collectMessages,
		compareCFBName,
		computeSectors,
		createMSG,
		decodeMIMEBase64,
		decodeMIMEEncoding,
		decodeMIMEText,
		decodeQuotedPrintable,
		decodePercentEncoding,
		decodeText,
		decompressRTF,
		detectFormat,
		extractAddresses,
		extractMessage,
		extractMessageFromMSG,
		extractMIMEHeader,
		extractMIMEHeaders,
		extractRTFHTML,
		fileTimeToUTCString,
		formatEmailAddress,
		inferCharset,
		inferExtension,
		isEmailAttachment,
		isEmailChain,
		isEmailFormat,
		isEmailMessage,
		isMSGError,
		matchesEML,
		matchesMSG,
		messageToHTML,
		MSG,
		MSG_CATEGORY_ROOT,
		MSG_FILE_HEADER,
		MSGError,
		parseContentId,
		parseEML,
		parseMIMEPart,
		readMicrosoftUUID,
		readUTF16String,
		removeComments,
		renderMessageHTML,
		renderMessageText,
		resolveCharset,
		resolveCodepage,
		rewriteImageSources,
		roundUpToMultiple,
		scanContentIds,
		scanSeparators,
		supportsEncoding,
		toHexLower,
		truncateAtNull,
		unquoteText,
	} = await import('@src/core')
	const { HTML, SAFE_ATTRIBUTES, renderHTML, renderText } = await import('@orkestrel/html')
	const { htmlToMarkdown, renderMarkdown } = await import('@orkestrel/markdown')
	const { describe, expect, it } = await import('vitest')
	const { readFixture } = await import('./setupServer.js')
	const own = requireValue(
		rows.find((row) => row.entry.spec === GUIDE_SPEC),
		`Missing manifest row: ${GUIDE_SPEC}`,
	)

	it('loads every indexed guide input', () => {
		expect(root.length).toBeGreaterThan(0)
		expect(report.input).toEqual([])
	})

	it('lists at least one guide in the manifest', () => {
		expect(rows.length).toBeGreaterThan(0)
	})

	it('constructs the package guide row', () => {
		expect(rows.map((row) => row.entry.spec)).toContain(GUIDE_SPEC)
	})

	// The example half of the equality case is silent over an empty population: with no
	// title on both sides `findDrift` compares no pair and the case passes on the summaries
	// alone. This pins the population this repository's own guide contributes, so removing
	// every `@example` title reddens the suite instead of quietly retiring half the gate.
	// The failure names both title sets, because a pin reporting only its own emptiness
	// leaves the reader to work out which side dropped the title.
	it('pairs at least one example title across the guide and the source', () => {
		expect(report.examples.titles.filter((finding) => finding.spec === own.entry.spec)).toEqual([])
	})

	// The README's pitch and the guide's tagline are one text, each read as the blockquote
	// under its file's H1. `README.md` is outside the concept index, so the reader is
	// applied to it directly rather than through a manifest row. Each side is guarded
	// against `undefined` first, so a file that lost its blockquote reports that rather
	// than reporting two absences as agreement.
	it('opens the README with the guide tagline', () => {
		expect(report.pitch).toEqual([])
	})

	describe.for(rows)('guide $entry.concept', ({ entry, guide, source }) => {
		it('uses only listed fence languages', () => {
			expect(report.fences.filter((finding) => finding.spec === entry.spec)).toEqual([])
		})

		it('extracts a non-empty documented surface', () => {
			expect(guide.surface().length).toBeGreaterThan(0)
		})
		it('re-exports every direct declaration that is not named internal', () => {
			const stranded = findMissingSymbols(source.exports(), source.surface())
			expect(stranded.filter((key) => !INTERNAL.includes(key))).toEqual([])
		})
		it('names no symbol internal that the barrel already exports', () => {
			const stranded = findMissingSymbols(source.exports(), source.surface())
			expect(INTERNAL.filter((key) => !stranded.includes(key))).toEqual([])
		})
		it('re-exports only direct declarations', () => {
			expect(findMissingSymbols(source.surface(), source.exports())).toEqual([])
		})
		it('documents every barrel export', () => {
			expect(findMissingSymbols(source.surface(), guide.surface())).toEqual([])
		})
		it('documents only barrel exports', () => {
			expect(findMissingSymbols(guide.surface(), source.surface())).toEqual([])
		})

		it('exposes no hidden module-scope declarations', () => {
			expect(source.hidden().map(computeSymbolKey)).toEqual([])
		})

		it('keeps behavioral interfaces and implementing classes in parity', () => {
			expect(report.methods.filter((finding) => finding.spec === entry.spec)).toEqual([])
			expect(report.declarations.filter((finding) => finding.spec === entry.spec)).toEqual([])
		})

		// The equality gate: a `Summary` cell against its export's description paragraph, a
		// titled fence against the `@example` of that title. `findDrift` owns the comparison
		// and names both sides; converge the two sides through `npm run test:guides`, never by
		// weakening this assertion. `findDrift` pairs an example only where a title is
		// present on both sides, so an untitled `@example` block is outside this case. Each
		// collected line is the spec, the key, and each side's text or `absent` — the same
		// worklist the native entry prints, so read a failure the same way. Select source
		// authority with `--to guide`, or guide authority with `--to source`.
		it('keeps every compared summary and example equal to its source', () => {
			expect(report.drift.filter((finding) => finding.spec === entry.spec)).toEqual([])
		})

		it('documents an example for every Surface function', () => {
			expect(report.examples.functions.filter((finding) => finding.spec === entry.spec)).toEqual([])
		})

		it('documents an example for every method', () => {
			expect(report.examples.methods.filter((finding) => finding.spec === entry.spec)).toEqual([])
		})

		it('imports only real exports in every ```ts fence', () => {
			expect(report.imports.filter((finding) => finding.spec === entry.spec)).toEqual([])
		})

		it('resolves every relative link', () => {
			expect(report.links.filter((finding) => finding.spec === entry.spec)).toEqual([])
		})
		it('links only to test files that exist', () => {
			expect(report.tests.filter((finding) => finding.spec === entry.spec)).toEqual([])
		})
	})

	// Each case below transcribes one flagship fence from `guides/msg.md` and asserts the value
	// its comments claim. A fence describing a value loosely — "a UTC date string", "a standalone
	// CFB binary" — is asserted as the property the description names.

	const EML_SOURCE =
		'Subject: Hello\r\nFrom: sender@example.dev\r\nTo: reader@example.dev\r\n\r\nBody text'

	describe('flagship fences', () => {
		it('narrows the Surface fence Result before touching the parsed chain', () => {
			const bytes = new TextEncoder().encode(EML_SOURCE)
			const result = createMSG({ bytes, name: 'message.eml' })

			expect(isSuccess(result)).toBe(true)
			if (!isSuccess(result)) throw new Error('Expected createMSG success')
			expect(result.value.chain.format).toBe('eml')
			expect(result.value.chain.messages[0]?.text).toBe('Body text')
		})

		it('dispatches the Errors fence on the code and reads the context back', () => {
			const caught = captureError(() => {
				throw new MSGError('MALFORMED', 'bad input', { offset: 8 })
			})

			expect(isMSGError(caught)).toBe(true)
			expect(isMSGError(caught) && caught.code === 'MALFORMED').toBe(true)
			expect(isMSGError(caught) ? caught.context : undefined).toStrictEqual({ offset: 8 })
			// Presence guard beside the executed assertion above. The transcription constructs the
			// error with its own arguments, so a fence that stopped passing the context would leave
			// the assertion green while the documented call logged `undefined`.
			expect(requireValue(files['guides/msg.md'], 'Missing file: guides/msg.md')).toContain(
				"new MSGError('MALFORMED', 'bad input', { offset: 8 })",
			)
		})

		it('returns the values the Helpers fence annotates', () => {
			expect(truncateAtNull('abc\0def')).toBe('abc')
			expect(toHexLower(255, 4)).toBe('00ff')
			expect(roundUpToMultiple(10, 8)).toBe(16)
			expect(computeSectors(100, 64)).toBe(2)
			expect(compareCFBName('a', 'b')).toBeLessThan(0)
			expect(matchesMSG(new Uint8Array(8))).toBe(false)
			expect(matchesEML('From: alice@example.test\r\nSubject: Hi\r\n\r\nBody')).toBe(true)
			expect(resolveCodepage(1251)).toBe('windows-1251')
			expect(resolveCodepage(undefined)).toBe('windows-1252')
			expect(resolveCharset(204, 1252)).toBe(1251)
			expect(decompressRTF(new Uint8Array(16))).toBeUndefined()
			expect(
				extractRTFHTML(new TextEncoder().encode('{\\rtf1\\fromhtml1 {\\*\\htmltag <p>}hi}')),
			).toBe('<p>hi')
			expect(detectFormat('message.eml', undefined)).toBe('eml')
			expect(decodeText(new Uint8Array([0xe9]), 'windows-1252')).toBe('é')
			expect(decodeText(new Uint8Array([0x41]), 'x-unknown')).toBeUndefined()
			expect(supportsEncoding('koi8-r')).toBe(true)
			expect(inferCharset(new Uint8Array([0xe9]))).toBe('windows-1252')
			expect(formatEmailAddress('A', 'a@x.dev')).toBe('A <a@x.dev>')
			expect(inferExtension('image/png')).toBe('.png')

			const encoded = new TextEncoder().encode('aGk=')
			expect(decodeMIMEBase64(encoded)).toStrictEqual(new Uint8Array([104, 105]))
			expect(decodeQuotedPrintable(new TextEncoder().encode('h=69'))).toStrictEqual(
				new Uint8Array([104, 105]),
			)
			expect(decodeMIMEEncoding(encoded, 'base64')).toStrictEqual(new Uint8Array([104, 105]))
			expect(decodeMIMEText(encoded, 'base64', 'utf-8')).toBe('hi')
		})

		it('reads the Helpers fence trailing block, whose values the comments describe', () => {
			const view = new DataView(new Uint8Array([0x48, 0x00, 0x69, 0x00]).buffer)

			expect(readUTF16String(view, 0, 2)).toBe('Hi')
			expect(fileTimeToUTCString(0, 0)).toBe(new Date(Date.UTC(1601, 0, 1)).toUTCString())
			expect(readMicrosoftUUID(new Uint8Array(16), 0)).toMatch(
				/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
			)
		})

		it('reads the header values the Helpers fence closing block annotates', () => {
			expect(scanSeparators('a; b="c;d"; e', ';')).toStrictEqual([1, 10])
			expect(removeComments('text/plain (Plain text)')).toBe('text/plain')
			expect(unquoteText('"Roe, Rick"')).toBe('Roe, Rick')
			expect(decodePercentEncoding('r%C3%A9sum%C3%A9')).toStrictEqual(
				new TextEncoder().encode('résumé'),
			)
			expect(
				extractMIMEHeader("attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf").params.get(
					'filename',
				),
			).toBe('résumé.pdf')
			expect(extractMIMEHeaders('Subject: Minutes; draft two').get('subject')?.value).toBe(
				'Minutes; draft two',
			)
			expect(
				extractAddresses('Team <team@example.test>, "Roe, Rick" <rick@example.test>'),
			).toStrictEqual(['Team <team@example.test>', 'Roe, Rick <rick@example.test>'])
		})

		it('burns the Shapers fence entry list into bytes with the CFB header signature', () => {
			// The fence writes the exported category rather than a bare 5, so this pins the two
			// together: a change to the constant reddens here instead of leaving the fence stale.
			expect(MSG_CATEGORY_ROOT).toBe(5)

			const entries: readonly MSGBurnerEntry[] = [
				{ name: 'Root Entry', category: MSG_CATEGORY_ROOT, length: 0 },
			]
			const burned = burnCFB(entries)

			expect(burned).toBeInstanceOf(Uint8Array)
			expect(Array.from(burned.subarray(0, MSG_FILE_HEADER.length))).toEqual(MSG_FILE_HEADER)
			expect(matchesMSG(burned)).toBe(false)
		})

		it('projects the Helpers fence MIME tree and MSG field tree into the documented messages', () => {
			const part = parseMIMEPart(new TextEncoder().encode('Subject: Hi\r\n\r\nBody text'))

			expect(extractMessage(part)).toStrictEqual({
				from: '',
				to: [],
				cc: [],
				subject: 'Hi',
				date: undefined,
				text: 'Body text',
				html: '',
				attachments: [],
			})

			const forwarded = parseMIMEPart(
				new TextEncoder().encode('Content-Type: message/rfc822\r\n\r\nSubject: Inner\r\n\r\nHi'),
			)
			expect(collectMessages(forwarded).map((message) => message.subject)).toStrictEqual([
				'',
				'Inner',
			])

			const fields: MSGFieldData = { category: 'msg', subject: 'Hi' }
			const projected = extractMessageFromMSG({
				parse: () => fields,
				attachment: (index: number): MSGAttachment => ({
					name: `a${index}`,
					bytes: new Uint8Array(0),
				}),
			})

			expect(isEmailMessage(projected)).toBe(true)
			expect(projected.subject).toBe('Hi')
		})

		it('projects the Compilers fence message to the values its comments claim', () => {
			const message: EmailMessage = {
				from: 'Ada <ada@example.test>',
				to: [],
				cc: [],
				subject: 'Logo',
				date: undefined,
				text: '',
				html: '<p>Hi</p><img src="cid:logo%40example.test" alt="Logo"><img src="https://tracker.example.test/p.gif">',
				attachments: [
					{
						name: 'logo.png',
						mimeType: 'image/png',
						bytes: new Uint8Array(0),
						id: 'logo@example.test',
					},
				],
			}

			expect(parseContentId('cid:logo%40example.test')).toBe('logo@example.test')
			const document = messageToHTML(message)
			expect([...scanContentIds(document)]).toStrictEqual(['logo@example.test'])
			expect(
				rewriteImageSources(
					document,
					new Map([['logo@example.test', 'https://cdn.example.test/logo.png']]),
				).children.slice(1),
			).toStrictEqual([
				{
					category: 'element',
					name: 'img',
					attributes: [
						{ name: 'src', value: 'https://cdn.example.test/logo.png' },
						{ name: 'alt', value: 'Logo' },
					],
					children: [],
				},
				{ category: 'element', name: 'img', attributes: [], children: [] },
			])

			expect(
				renderMessageHTML(
					message,
					(attachment) => `blob:https://app.example.test/${attachment.name}`,
				),
			).toBe('<p>Hi</p><img src="blob:https://app.example.test/logo.png" alt="Logo"><img>')
			expect(renderMessageHTML(message)).toBe('<p>Hi</p><img alt="Logo"><img>')
			expect(renderMessageText({ ...message, html: '', text: 'Line one\r\nLine two' })).toBe(
				'Line one\r\nLine two',
			)
		})

		it('renders the Sanitization policy fences to the values their comments claim', () => {
			const message: EmailMessage = {
				from: 'Ada <ada@example.test>',
				to: [],
				cc: [],
				subject: 'Chart',
				date: undefined,
				text: '',
				html: '<p onclick="track()">Q3</p><img src="cid:chart" alt="Chart"><img src="https://tracker.example.test/p.gif" alt="Pixel"><a href="blob:https://mail.example.test/7">Saved copy</a><script>track()</script>',
				attachments: [
					{ name: 'chart.png', mimeType: 'image/png', bytes: new Uint8Array(0), id: 'chart' },
				],
			}

			expect(renderMessageHTML(message, () => 'data:image/png;base64,AAAA')).toBe(
				'<p>Q3</p><img alt="Chart"><img alt="Pixel"><a href="blob:https://mail.example.test/7">Saved copy</a>',
			)
			expect(renderMessageHTML(message, (attachment) => `/attachments/${attachment.name}`)).toBe(
				'<p>Q3</p><img src="/attachments/chart.png" alt="Chart"><img alt="Pixel"><a href="blob:https://mail.example.test/7">Saved copy</a>',
			)
			expect(renderMessageText(message)).toBe('Q3\nSaved copy')
			expect(
				renderHTML(
					new HTML(messageToHTML(message)).sanitize({ attributes: [...SAFE_ATTRIBUTES, 'src'] })
						.document,
				),
			).toBe(
				'<p>Q3</p><img alt="Chart"><img src="https://tracker.example.test/p.gif" alt="Pixel"><a>Saved copy</a>',
			)
		})

		it('projects the composition fences to the values their comments claim', () => {
			const newsletter: EmailMessage = {
				from: 'Team <team@example.test>',
				to: [],
				cc: [],
				subject: 'Minutes',
				date: undefined,
				text: '',
				html: '<nav><a href="/archive">Archive</a></nav><main><h1>Minutes</h1><p>Ship on <b>Friday</b>.</p><img src="cid:logo" alt="Logo"></main><footer>Unsubscribe</footer>',
				attachments: [],
			}

			const content = new HTML(messageToHTML(newsletter)).distill()
			expect(renderHTML(content.document)).toBe(
				'<h1>Minutes</h1><p>Ship on <b>Friday</b>.</p><img alt="Logo">',
			)
			expect(renderText(content.document)).toBe('Minutes\nShip on Friday.')
			expect(renderMarkdown(htmlToMarkdown(messageToHTML(newsletter)))).toBe(
				'[Archive](/archive)\n\n# Minutes\n\nShip on **Friday**.\n\n![Logo]()\n\nUnsubscribe',
			)
		})

		it('parses the Parsers fence text into the documented tree and EML chain', () => {
			const part = parseMIMEPart(new TextEncoder().encode('Subject: Hi\r\n\r\nBody text'))

			expect(part.body).toStrictEqual(new TextEncoder().encode('Body text'))
			expect(part.parts).toStrictEqual([])
			expect(part.headers.get('subject')?.value).toBe('Hi')
			expect(parseEML('From: alice@example.test\r\nSubject: Hi\r\n\r\nBody')?.format).toBe('eml')
		})

		it('answers true for every Validators fence value', () => {
			expect(isRecord({})).toBe(true)
			expect(isEmailFormat('eml')).toBe(true)
			expect(
				isEmailAttachment({ name: 'a.txt', mimeType: 'text/plain', bytes: new Uint8Array() }),
			).toBe(true)
			expect(
				isEmailMessage({
					from: '',
					to: [],
					cc: [],
					subject: '',
					date: undefined,
					text: '',
					html: '',
					attachments: [],
				}),
			).toBe(true)
			expect(isEmailChain({ format: 'eml', messages: [] })).toBe(true)
		})

		it('exposes what the MSG fence reads off a parsed instance', () => {
			const bytes = new TextEncoder().encode(EML_SOURCE)
			const msg = new MSG({ bytes, name: 'message.eml' })

			expect(msg.options).toStrictEqual({})
			expect(msg.chain.format).toBe('eml')
			expect(msg.chain.messages[0]?.text).toBe('Body text')
			expect(msg.fields).toBeUndefined()
		})

		it('reaches the Factories and Methods fences through a real .msg file', () => {
			const result = createMSG(readFixture('test.msg'))

			expect(isSuccess(result)).toBe(true)
			if (!isSuccess(result)) throw new Error('Expected createMSG success for test.msg')
			const msg = result.value
			expect(msg.chain.format).toBe('msg')

			const first = msg.attachment(0)
			expect(typeof first.name).toBe('string')
			expect(first.bytes).toBeInstanceOf(Uint8Array)

			const rebuilt = msg.burn()
			expect(rebuilt).toBeInstanceOf(Uint8Array)
			expect(matchesMSG(rebuilt)).toBe(true)
		})
	})
})
