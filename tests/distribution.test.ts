import { cpSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
	DISTRIBUTION_RUNTIME_CONDITIONS,
	buildDistributionCases,
	createDistributionSuite,
	readDistributionManifestName,
	readDistributionOutput,
	resolveDistributionTarget,
	runDistributionNode,
	writeDistributionFile,
} from './setupDistribution.js'

const DISTRIBUTION_SUITE = createDistributionSuite()

describe('installed package consumer', () => {
	const cases = buildDistributionCases(DISTRIBUTION_SUITE).map((row) => [row.label, row] as const)

	beforeAll(() => DISTRIBUTION_SUITE.start())

	afterAll(() => DISTRIBUTION_SUITE.destroy())

	it.for(cases)('proves the package %s', async ([, row], context) => {
		const observation = await row.observe(context)
		expect(observation.actual).toStrictEqual(observation.expected)
	})

	it('recognizes branded MSG errors across installed module copies [requires the registry]', (context) => {
		const stage = DISTRIBUTION_SUITE.read(context)
		const name = readDistributionManifestName(join(stage.installed, 'package.json'))
		const copy = join(dirname(stage.installed), 'msg-copy')
		cpSync(stage.installed, copy, { recursive: true })
		const entry = stage.entries.find((candidate) => candidate.subpath === '.')
		const moduleTarget = resolveDistributionTarget(
			entry?.mapping,
			DISTRIBUTION_RUNTIME_CONDITIONS.module,
		)
		const commonjsTarget = resolveDistributionTarget(
			entry?.mapping,
			DISTRIBUTION_RUNTIME_CONDITIONS.commonjs,
		)
		if (moduleTarget === undefined || commonjsTarget === undefined) {
			throw new Error('The package root entry must declare both import and require targets')
		}
		const driver = join(stage.consumer, 'errors.mjs')
		writeDistributionFile(
			driver,
			`import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const original = await import(process.argv[2])
const copied = await import(process.argv[3])
const require = createRequire(import.meta.url)
const commonjs = require(process.argv[2])
const copiedCommonjs = require(process.argv[4])
const modules = [original, copied, commonjs, copiedCommonjs]
const brand = Symbol.for('@orkestrel/msg.MSGError')
class Derived extends original.MSGError {}
const subclass = new Derived('MALFORMED', 'subclass')
subclass.name = 'Derived'
assert.equal(new Set(modules.map((item) => item.MSGError)).size, modules.length)
for (const owner of modules) {
	const error = new owner.MSGError('MALFORMED', 'broken', { offset: 8 })
	const descriptor = Object.getOwnPropertyDescriptor(error, brand)
	assert.equal(descriptor?.value, error)
	assert.equal(descriptor?.enumerable, false)
	assert.equal(descriptor?.writable, false)
	const plain = {}
	Object.defineProperty(plain, brand, { value: plain })
	const lookalike = Object.assign(new Error('broken'), { code: 'MALFORMED', context: { offset: 8 } })
	for (const reader of modules) {
		assert.equal(reader.isMSGError(error), true)
		assert.equal(reader.isMSGError(subclass), true)
		assert.equal(reader.isMSGError(lookalike), false)
		assert.equal(reader.isMSGError(new Proxy(error, {})), false)
		assert.equal(reader.isMSGError(plain), false)
	}
}
`,
		)
		const result = runDistributionNode(
			[driver, name, pathToFileURL(join(copy, moduleTarget)).href, join(copy, commonjsTarget)],
			stage.consumer,
		)
		expect(readDistributionOutput(result)).toBe('')
		expect(result.status).toBe(0)
	})
})
