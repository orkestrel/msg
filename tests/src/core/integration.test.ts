import type { EmailAttachment, EmailMessage } from '@src/core'
import type { CensusOutcome } from '../../setupServer.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import {
	HOST_MAX_STRING_LENGTH,
	HOST_MAX_UTF16_BYTES,
	MIME_MAX_HEADER_BYTES,
	MSG,
	RTF_MAX_BYTES,
	RTF_UNCOMPRESSED_MAGIC,
	decompressRTF,
	extractRTFHTML,
	isMSGError,
	renderMessageHTML,
	renderMessageText,
} from '@src/core'
import { captureError, createRecorder, requireValue } from '@orkestrel/test'
import {
	CENSUS_BLOCK_SEEDS,
	CENSUS_CALLS,
	CENSUS_REFUSALS,
	CENSUS_SEEDS,
	VOLUME_BUILDERS,
	WORKSPACE_ROOT,
	buildCensusMessage,
	buildHTMLMessage,
	buildHeaderBlockEML,
	buildRTFDocument,
	collectCensusOutcomes,
	collectCensusSources,
	drawCensusInput,
	frameCompressedRTF,
	tallyCensusOutcomes,
} from '../../setupServer.js'

// Drives a real multipart/related file through `MSG` and both HTML doors, with no part replaced.

const RELATED = new Uint8Array(
	readFileSync(join(WORKSPACE_ROOT, 'tests', 'fixtures', 'related.eml')),
)
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

// Builds and decodes inputs of hundreds of megabytes; sized from a full contended run.
const BOUND_BUDGET = 120_000

describe('HTML projection of a parsed multipart/related message', () => {
	// parsed in a hook, so a constructor that throws fails these cases and leaves the file collected
	const messages: EmailMessage[] = []

	beforeAll(() => {
		messages.push(requireValue(new MSG({ bytes: RELATED, name: 'related.eml' }).chain.messages[0]))
	})

	it('renders the cid image through the handler and drops every unreferenced src', () => {
		const recorder = createRecorder<readonly [EmailAttachment]>()

		const html = renderMessageHTML(requireValue(messages[0]), (attachment) => {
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
		expect(renderMessageHTML(requireValue(messages[0]))).toBe(
			'<p>Hello team,</p><p>The revenue chart follows.</p><img alt="Revenue chart" width="600"><img width="1" height="1" alt=""><p>Regards,<br>Ada</p>',
		)
	})

	it('renders the body text without title, style, or script content', () => {
		expect(renderMessageText(requireValue(messages[0]))).toBe(
			'Hello team,\nThe revenue chart follows.\nRegards,\nAda',
		)
	})
})

describe.for(
	Array.from({ length: Math.ceil(CENSUS_SEEDS / CENSUS_BLOCK_SEEDS) }, (_, block) => ({
		first: block * CENSUS_BLOCK_SEEDS + 1,
		last: Math.min(CENSUS_SEEDS, (block + 1) * CENSUS_BLOCK_SEEDS),
	})),
)('untrusted-input census over seeds $first to $last', ({ first, last }) => {
	const outcomes: CensusOutcome[] = []

	beforeAll(() => {
		const sources = collectCensusSources()
		for (let seed = first; seed <= last; seed++) {
			outcomes.push(...collectCensusOutcomes(drawCensusInput(sources, seed)))
		}
	})

	it('refuses every malformed input with MSGError and throws nothing else', () => {
		expect(outcomes.filter((outcome) => outcome.verdict === 'thrown').slice(0, 5)).toStrictEqual([])
	})

	it('returns from burn and every listed attachment on each constructed .msg instance', () => {
		expect(
			outcomes
				.filter(
					(outcome) =>
						outcome.format === 'msg' &&
						outcome.form !== 'shrunk' &&
						(outcome.call === 'burn' || outcome.call === 'attachment(i)') &&
						outcome.verdict !== 'returned',
				)
				.slice(0, 5),
		).toStrictEqual([])
	})

	it('returns and refuses through every public call', () => {
		const tally = tallyCensusOutcomes(outcomes)
		expect(
			CENSUS_CALLS.filter(
				(call) => call !== 'attachment(past)' && (tally.get(call)?.returned ?? 0) === 0,
			),
		).toStrictEqual([])
		expect(CENSUS_REFUSALS.filter((call) => (tally.get(call)?.refused ?? 0) === 0)).toStrictEqual(
			[],
		)
	})
})

describe('crafted census file', () => {
	it('constructs every embedded attachment of the crafted file and throws nothing', () => {
		const bytes = buildCensusMessage()
		const crafted = collectCensusOutcomes({
			seed: 0,
			source: 'census.msg',
			format: 'msg',
			mutation: 'none',
			form: 'plain',
			bytes,
			input: bytes,
			depth: 0,
		})

		expect(
			crafted
				.filter((outcome) => outcome.call === 'construct')
				.map((outcome) => [outcome.level, outcome.verdict]),
		).toStrictEqual([
			[0, 'returned'],
			[1, 'returned'],
			[1, 'returned'],
			[2, 'returned'],
			[1, 'returned'],
		])
		expect(crafted.filter((outcome) => outcome.verdict === 'thrown')).toStrictEqual([])
	})
})

describe('declared bounds through the public calls', { timeout: BOUND_BUDGET }, () => {
	it('parses a header block at MIME_MAX_HEADER_BYTES and refuses one byte past it with RANGE', () => {
		const at = new MSG({ bytes: buildHeaderBlockEML(MIME_MAX_HEADER_BYTES), name: 'message.eml' })
		const past = captureError(
			() => new MSG({ bytes: buildHeaderBlockEML(MIME_MAX_HEADER_BYTES + 1), name: 'message.eml' }),
		)

		expect(at.chain.messages[0]?.subject.length).toBe(MIME_MAX_HEADER_BYTES - 11)
		expect(isMSGError(past) && past.code).toBe('RANGE')
	})

	it('reads an RTF body of RTF_MAX_BYTES and answers undefined one byte past it', () => {
		const at = buildRTFDocument(RTF_MAX_BYTES)
		const past = buildRTFDocument(RTF_MAX_BYTES + 1)
		const framedAt = frameCompressedRTF(at, at.length, RTF_UNCOMPRESSED_MAGIC)
		const framedPast = frameCompressedRTF(past, past.length, RTF_UNCOMPRESSED_MAGIC)

		expect(decompressRTF(framedAt)?.length).toBe(RTF_MAX_BYTES)
		expect(extractRTFHTML(at)).toBe('<p>')
		expect(decompressRTF(framedPast)).toBeUndefined()
		expect(extractRTFHTML(past)).toBeUndefined()
		expect(
			[framedAt, framedPast].map(
				(compressedRTF) => new MSG(buildHTMLMessage({ compressedRTF })).chain.messages[0]?.html,
			),
		).toStrictEqual(['<p>', ''])
	})

	it('decodes a .msg string stream one byte under HOST_MAX_STRING_LENGTH and refuses one at it with RANGE', () => {
		const length = new MSG(requireValue(VOLUME_BUILDERS['msg-string8'])(HOST_MAX_STRING_LENGTH - 1))
			.chain.messages[0]?.text.length
		const at = captureError(
			() => new MSG(requireValue(VOLUME_BUILDERS['msg-string8'])(HOST_MAX_STRING_LENGTH)).fields,
		)

		expect(length).toBe(HOST_MAX_STRING_LENGTH - 1)
		expect(isMSGError(at) && at.code).toBe('RANGE')
	})

	it('decodes a .msg Unicode stream one code unit under HOST_MAX_UTF16_BYTES and refuses one at it with RANGE', () => {
		const length = new MSG(requireValue(VOLUME_BUILDERS['msg-unicode'])(HOST_MAX_UTF16_BYTES - 2))
			.chain.messages[0]?.text.length
		const at = captureError(
			() => new MSG(requireValue(VOLUME_BUILDERS['msg-unicode'])(HOST_MAX_UTF16_BYTES)).fields,
		)

		expect(length).toBe(HOST_MAX_UTF16_BYTES / 2 - 1)
		expect(isMSGError(at) && at.code).toBe('RANGE')
	})

	it('decodes an .eml utf-16le body one code unit under HOST_MAX_UTF16_BYTES and refuses one at it with RANGE', () => {
		const length = new MSG(requireValue(VOLUME_BUILDERS['eml-utf16'])(HOST_MAX_UTF16_BYTES - 2))
			.chain.messages[0]?.text.length
		const at = captureError(
			() => new MSG(requireValue(VOLUME_BUILDERS['eml-utf16'])(HOST_MAX_UTF16_BYTES)).chain,
		)

		expect(length).toBe(HOST_MAX_UTF16_BYTES / 2 - 1)
		expect(isMSGError(at) && at.code).toBe('RANGE')
	})
})
