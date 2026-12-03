import type { EmailAttachment } from '@src/core'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MSG, renderMessageHTML, renderMessageText } from '@src/core'
import { createRecorder, requireValue } from '@orkestrel/test'
import { WORKSPACE_ROOT } from '../../setupServer.js'

// Drives a real multipart/related file through `MSG` and both HTML doors, with no part replaced.

const RELATED = new Uint8Array(
	readFileSync(join(WORKSPACE_ROOT, 'tests', 'fixtures', 'related.eml')),
)
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

describe('HTML projection of a parsed multipart/related message', () => {
	const message = requireValue(new MSG({ bytes: RELATED, name: 'related.eml' }).chain.messages[0])

	it('renders the cid image through the handler and drops every unreferenced src', () => {
		const recorder = createRecorder<readonly [EmailAttachment]>()

		const html = renderMessageHTML(message, (attachment) => {
			recorder.handler(attachment)
			return `blob:https://app.example.test/${attachment.name}`
		})

		expect(html).toBe(
			'<p>Hello team,</p><p>The revenue chart follows.</p><img src="blob:https://app.example.test/chart.png" alt="Revenue chart" width="600"><img width="1" height="1" alt=""><p>Regards,<br>Ada</p>',
		)
		expect(recorder.calls.map(([attachment]) => attachment.id)).toStrictEqual([
			'chart@example.test',
		])
		expect([...requireValue(recorder.calls[0])[0].bytes]).toStrictEqual(PNG_SIGNATURE)
	})

	it('renders no src without a handler', () => {
		expect(renderMessageHTML(message)).toBe(
			'<p>Hello team,</p><p>The revenue chart follows.</p><img alt="Revenue chart" width="600"><img width="1" height="1" alt=""><p>Regards,<br>Ada</p>',
		)
	})

	it('renders the body text without title, style, or script content', () => {
		expect(renderMessageText(message)).toBe(
			'Hello team,\nThe revenue chart follows.\nRegards,\nAda',
		)
	})
})
