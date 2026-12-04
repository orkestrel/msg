import { describe, it, expect } from 'vitest'
import { isFailure, isSuccess } from '@orkestrel/contract'
import { createMSG, isMSGError } from '@src/core'
import { readFixture } from '../../setupServer.js'

// createMSG — the Result-returning boundary counterpart to `new MSG()`
// (which parses eagerly and throws). createMSG surfaces every parse failure
// as a Failure<MSGError> instead of throwing it; success wraps a working
// MSGInterface, and a host's allocation failure under memory pressure still propagates.

describe('createMSG — success', () => {
	it('parses a real .msg fixture into a working MSGInterface', () => {
		const bytes = readFixture('test.msg')
		const result = createMSG(bytes)

		expect(isSuccess(result)).toBe(true)
		if (!isSuccess(result)) throw new Error('unreachable')
		expect(result.value.chain.format).toBe('msg')
		expect(result.value.chain.messages).toHaveLength(1)
	})

	it('parses an .eml input into a working MSGInterface', () => {
		const text = 'Subject: Hello\r\n\r\nBody text'
		const bytes = new TextEncoder().encode(text)
		const result = createMSG({ bytes, name: 'message.eml' })

		expect(isSuccess(result)).toBe(true)
		if (!isSuccess(result)) throw new Error('unreachable')
		expect(result.value.chain.format).toBe('eml')
		expect(result.value.chain.messages[0]?.subject).toBe('Hello')
		expect(result.value.fields).toBeUndefined()
	})

	it('threads an { encoding } option through to .options', () => {
		const bytes = readFixture('test.msg')
		const result = createMSG(bytes, { encoding: 'latin1' })

		expect(isSuccess(result)).toBe(true)
		if (!isSuccess(result)) throw new Error('unreachable')
		expect(result.value.options).toEqual({ encoding: 'latin1' })
	})
})

describe('createMSG — failure', () => {
	it('never throws on malformed input — returns a Failure carrying an MSGError', () => {
		const bytes = new TextEncoder().encode('not a compound file at all')
		const result = createMSG(bytes)

		expect(isFailure(result)).toBe(true)
		if (!isFailure(result)) throw new Error('unreachable')
		expect(isMSGError(result.error)).toBe(true)
		if (!isMSGError(result.error)) throw new Error('unreachable')
		expect(result.error.code).toBe('UNSUPPORTED')
	})

	it('never throws on an empty input', () => {
		const result = createMSG(new Uint8Array(0))

		expect(isFailure(result)).toBe(true)
		if (!isFailure(result)) throw new Error('unreachable')
		expect(isMSGError(result.error)).toBe(true)
	})

	it('returns a Failure naming an encoding the host refuses', () => {
		const result = createMSG(readFixture('test.msg'), { encoding: 'x-unknown' })

		expect(isFailure(result)).toBe(true)
		if (!isFailure(result)) throw new Error('unreachable')
		expect(isMSGError(result.error) && result.error.code).toBe('UNSUPPORTED')
		expect(isMSGError(result.error) && result.error.context?.encoding).toBe('x-unknown')
	})
})
