import { describe, it, expect } from 'vitest'
import { decodeLossyUTF8, isMSGError, parseMIMEPart } from '@src/core'
import { captureError } from '@orkestrel/test'
import { buildEml, buildNestedMultipart } from '../../setup.js'

// parsers.ts holds parseMIMEPart, the recursive raw-text-to-MIMEPart coercion
// MSG.ts's construction path composes. Full end-to-end parsing behavior lives
// in MSG.test.ts.

describe('parseMIMEPart', () => {
	it('parses a small multipart message into its child parts', () => {
		const raw = decodeLossyUTF8(
			buildEml(
				[['Content-Type', 'multipart/mixed; boundary="XYZ"']],
				'--XYZ\r\nContent-Type: text/plain\r\n\r\nHello\r\n--XYZ\r\nContent-Type: text/html\r\n\r\n<p>Hi</p>\r\n--XYZ--',
			),
		)

		const part = parseMIMEPart(raw)

		expect(part.parts).toHaveLength(2)
		expect(part.parts[0]?.headers.get('content-type')?.value).toBe('text/plain')
		expect(part.parts[0]?.body).toBe('Hello')
		expect(part.parts[1]?.headers.get('content-type')?.value).toBe('text/html')
		expect(part.parts[1]?.body).toBe('<p>Hi</p>')
	})

	it('parses a non-multipart message with an empty parts list', () => {
		const raw = decodeLossyUTF8(buildEml([['Content-Type', 'text/plain']], 'just text'))
		const part = parseMIMEPart(raw)
		expect(part.parts).toEqual([])
		expect(part.body).toBe('just text')
	})

	it('throws MSGError CYCLE once nesting exceeds the maximum depth', () => {
		const raw = decodeLossyUTF8(buildNestedMultipart(60))

		const thrown = captureError(() => parseMIMEPart(raw))

		expect(isMSGError(thrown)).toBe(true)
		expect(isMSGError(thrown) && thrown.code).toBe('CYCLE')
	})
})
