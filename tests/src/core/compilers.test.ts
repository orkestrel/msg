import type { EmailAttachment, EmailMessage } from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	HTML_MAX_LENGTH,
	HTML_MAX_OPENERS,
	isMSGError,
	renderMessageHTML,
	renderMessageText,
} from '@src/core'
import { captureError, createRecorder } from '@orkestrel/test'
import { parseDocument } from '@orkestrel/html'

// compilers.ts holds the two doors that project a message body through the
// `@orkestrel/html` sanitize floor. Each case builds its message from inert data.

const EMPTY_MESSAGE: EmailMessage = Object.freeze({
	from: '',
	to: [],
	cc: [],
	subject: '',
	date: undefined,
	text: '',
	html: '',
	attachments: [],
})
const LOGO: EmailAttachment = Object.freeze({
	name: 'logo.png',
	mimeType: 'image/png',
	bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
	id: 'logo@example.test',
})
const REPORT: EmailAttachment = Object.freeze({
	name: 'report.pdf',
	mimeType: 'application/pdf',
	bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
	id: 'report@example.test',
})
const NEWSLETTER: EmailMessage = Object.freeze({
	...EMPTY_MESSAGE,
	html: '<p onclick="x()">Hi</p><img src="cid:logo@example.test" alt="Logo"><img src="https://tracker.example.test/p.gif" alt=""><script>track()</script>',
	attachments: [LOGO, REPORT],
})

describe('renderMessageHTML', () => {
	it('renders a referenced image with the URL its handler answers', () => {
		const html = renderMessageHTML(
			NEWSLETTER,
			(attachment) => `blob:https://app.example.test/${attachment.name}`,
		)

		expect(html).toBe(
			'<p>Hi</p><img src="blob:https://app.example.test/logo.png" alt="Logo"><img alt="">',
		)
	})

	it('renders no src without a handler', () => {
		expect(renderMessageHTML(NEWSLETTER)).toBe('<p>Hi</p><img alt="Logo"><img alt="">')
	})

	it.each(['data:image/png;base64,iVBORw0KGgo=', 'javascript:alert(1)', 'cid:logo@example.test'])(
		'leaves the image without src when its handler answers %s',
		(url) => {
			expect(renderMessageHTML(NEWSLETTER, () => url)).toBe('<p>Hi</p><img alt="Logo"><img alt="">')
		},
	)

	it('leaves the image without src when its handler answers undefined', () => {
		expect(renderMessageHTML(NEWSLETTER, () => undefined)).toBe(
			'<p>Hi</p><img alt="Logo"><img alt="">',
		)
	})

	it('keeps an https URL its handler answers', () => {
		expect(renderMessageHTML(NEWSLETTER, () => 'https://cdn.example.test/logo.png')).toBe(
			'<p>Hi</p><img src="https://cdn.example.test/logo.png" alt="Logo"><img alt="">',
		)
	})

	it('resolves a percent-encoded cid URL to the attachment whose id it decodes to', () => {
		const message: EmailMessage = {
			...EMPTY_MESSAGE,
			html: '<img src="cid:%61@x">',
			attachments: [{ ...LOGO, id: 'a@x' }],
		}

		expect(
			renderMessageHTML(message, (attachment) => `blob:https://app.example.test/${attachment.id}`),
		).toBe('<img src="blob:https://app.example.test/a@x">')
	})

	it('calls its handler once per referenced id that an attachment matches', () => {
		const recorder = createRecorder<readonly [EmailAttachment]>()
		const message: EmailMessage = {
			...NEWSLETTER,
			html: '<img src="cid:logo@example.test"><img src="CID:logo%40example.test"><img src="cid:absent@example.test">',
		}

		renderMessageHTML(message, (attachment) => {
			recorder.handler(attachment)
			return undefined
		})

		expect(recorder.calls).toStrictEqual([[LOGO]])
	})

	it('resolves a repeated id to the first attachment that carries it', () => {
		const message: EmailMessage = {
			...EMPTY_MESSAGE,
			html: '<img src="cid:logo@example.test">',
			attachments: [LOGO, { ...REPORT, id: 'logo@example.test' }],
		}

		expect(
			renderMessageHTML(message, (attachment) => `https://cdn.example.test/${attachment.name}`),
		).toBe('<img src="https://cdn.example.test/logo.png">')
	})

	it('propagates the error its handler throws unchanged', () => {
		const failure = new RangeError('object URL quota reached')

		const caught = captureError(() =>
			renderMessageHTML(NEWSLETTER, () => {
				throw failure
			}),
		)

		expect(caught).toBe(failure)
	})

	it('renders a text-only body as escaped preformatted text', () => {
		const message: EmailMessage = { ...EMPTY_MESSAGE, text: 'a < b & c\r\n  next' }
		const rendered = renderMessageHTML(message)

		expect(rendered).toBe('<pre>a &lt; b &amp; c&#13;\n  next</pre>')
		expect(parseDocument(rendered).children[0]).toMatchObject({
			children: [{ value: message.text }],
		})
	})

	it('renders an empty string for a message with no body', () => {
		expect(renderMessageHTML(EMPTY_MESSAGE)).toBe('')
	})

	it('renders a body holding HTML_MAX_OPENERS openers without throwing', () => {
		const html = '<'.repeat(HTML_MAX_OPENERS)

		expect(() => renderMessageHTML({ ...EMPTY_MESSAGE, html })).not.toThrow()
	})

	it('throws MSGError RANGE for a body holding one opener past HTML_MAX_OPENERS', () => {
		const html = '<'.repeat(HTML_MAX_OPENERS + 1)
		const thrown = captureError(() => renderMessageHTML({ ...EMPTY_MESSAGE, html }))

		expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
	})

	it('renders an HTML body of HTML_MAX_LENGTH code units without throwing', () => {
		const html = ' '.repeat(HTML_MAX_LENGTH)

		expect(() => renderMessageHTML({ ...EMPTY_MESSAGE, html })).not.toThrow()
	})

	it('throws MSGError RANGE for an HTML body one code unit past HTML_MAX_LENGTH', () => {
		const html = ' '.repeat(HTML_MAX_LENGTH + 1)
		const thrown = captureError(() => renderMessageHTML({ ...EMPTY_MESSAGE, html }))

		expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
	})

	it('throws MSGError RANGE for a text body one code unit past HTML_MAX_LENGTH', () => {
		const text = ' '.repeat(HTML_MAX_LENGTH + 1)
		const thrown = captureError(() => renderMessageHTML({ ...EMPTY_MESSAGE, text }))

		expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
	})

	it('throws MSGError RANGE for a paragraph around 110000000 ampersands', () => {
		const html = `<p>${'&'.repeat(110_000_000)}</p>`
		const thrown = captureError(() => renderMessageHTML({ ...EMPTY_MESSAGE, html }))

		expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
	})
})

describe('renderMessageText', () => {
	it('returns a text-only body exactly, CRLF line endings included', () => {
		const text = 'Hello team,\r\n\r\n  The report is attached.\tThanks\r\n'

		expect(renderMessageText({ ...EMPTY_MESSAGE, text })).toBe(text)
	})

	it('returns the sanitized text of an HTML-only body without title, style, or script content', () => {
		const message: EmailMessage = {
			...EMPTY_MESSAGE,
			html: '<html><head><title>Weekly</title><style>p{color:red}</style></head><body><p>Hello</p><script>track()</script><p>Team</p></body></html>',
		}

		expect(renderMessageText(message)).toBe('Hello\nTeam')
	})

	it('reads the HTML body when the message carries both bodies', () => {
		expect(renderMessageText({ ...EMPTY_MESSAGE, html: '<p>Rich</p>', text: 'Plain' })).toBe('Rich')
	})

	it('returns an empty string for a message with no body', () => {
		expect(renderMessageText(EMPTY_MESSAGE)).toBe('')
	})

	it('reads a body holding HTML_MAX_OPENERS openers without throwing', () => {
		const html = '<'.repeat(HTML_MAX_OPENERS)

		expect(() => renderMessageText({ ...EMPTY_MESSAGE, html })).not.toThrow()
	})

	it('throws MSGError RANGE for a body holding one opener past HTML_MAX_OPENERS', () => {
		const html = '<'.repeat(HTML_MAX_OPENERS + 1)
		const thrown = captureError(() => renderMessageText({ ...EMPTY_MESSAGE, html }))

		expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
	})

	it('reads an HTML body of HTML_MAX_LENGTH code units without throwing', () => {
		const html = ' '.repeat(HTML_MAX_LENGTH)

		expect(() => renderMessageText({ ...EMPTY_MESSAGE, html })).not.toThrow()
	})

	it('throws MSGError RANGE for an HTML body one code unit past HTML_MAX_LENGTH', () => {
		const html = ' '.repeat(HTML_MAX_LENGTH + 1)
		const thrown = captureError(() => renderMessageText({ ...EMPTY_MESSAGE, html }))

		expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
	})

	it('throws MSGError RANGE for a text body one code unit past HTML_MAX_LENGTH', () => {
		const text = ' '.repeat(HTML_MAX_LENGTH + 1)
		const thrown = captureError(() => renderMessageText({ ...EMPTY_MESSAGE, text }))

		expect(isMSGError(thrown) && thrown.code).toBe('RANGE')
	})
})
