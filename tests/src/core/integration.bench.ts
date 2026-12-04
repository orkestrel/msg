import { describe, expect, it } from 'vitest'
import { MSG } from '@src/core'
import { requireValue } from '@orkestrel/test'
import {
	SCALE_MSG_FAMILIES,
	SCALE_PATCHES,
	driveEveryCall,
	readScaleBase,
} from '../../setupServer.js'

// Reads the `embedded` cost family of the untrusted-input census: every public call grows within
// 4 × (1 + the larger round spread) at each 4N step, and one `attachment(index)` read stays flat.
// Run it as a `--solo` lane ticket: `npm run test:bench -- tests/src/core/integration.bench.ts`.

const ROUNDS = 5
const LADDER = [512, 2048, 8192]
// a per-burn scan of the root's children grows an attachment read with the count; a read that
// stays inside twice its base reading at 16 times the count holds no such term
const FLAT_BAR = 2
const PROBES = 64
const BUDGET = 900_000

describe('embedded cost family', () => {
	it(
		'grows every public call within its bar at each 4N step and reads an attachment in flat time',
		{ timeout: BUDGET },
		async ({ bench }) => {
			const build = requireValue(SCALE_MSG_FAMILIES['embedded'])
			const steps: Array<{
				readonly count: number
				readonly every: number
				readonly spread: number
				readonly read: number
			}> = []
			for (const count of LADDER) {
				const bytes = build(count)
				expect(driveEveryCall(bytes, 'msg')).toStrictEqual([])
				const every = await bench(`every call at ${count}`, () => {
					driveEveryCall(bytes, 'msg')
				}).run({ iterations: ROUNDS, time: 0, warmup: false, throws: true })
				const msg = new MSG(bytes)
				const indexes = Array.from({ length: PROBES }, (_, probe) =>
					Math.floor((probe * count) / PROBES),
				)
				const read = await bench(`attachment reads at ${count}`, () => {
					for (const index of indexes) msg.attachment(index)
				}).run({ iterations: ROUNDS, time: 0, warmup: false, throws: true })
				const step = {
					count,
					every: every.latency.p50,
					spread: every.latency.max / every.latency.min - 1,
					read: read.latency.p50,
				}
				// the first rung compares with itself
				const previous = steps.at(-1) ?? step
				const first = steps[0] ?? step
				steps.push(step)
				const ratio = step.every / previous.every
				const bar = 4 * (1 + Math.max(step.spread, previous.spread))
				console.log(
					`embedded ${previous.count} to ${count}: every call ${step.every.toFixed(1)} ms, ${ratio.toFixed(2)} against ${bar.toFixed(2)} (spread ${step.spread.toFixed(2)}); ${PROBES} attachment reads ${step.read.toFixed(3)} ms, ${(step.read / first.read).toFixed(2)} times the first rung`,
				)
				expect(ratio).toBeLessThanOrEqual(bar)
				expect(step.read / first.read).toBeLessThanOrEqual(FLAT_BAR)
			}
		},
	)

	it.for(['rightList', 'leftList', 'shareChild', 'innerLists'])(
		'grows every public call within its bar at a 4N step under the %s pointer rule',
		{ timeout: BUDGET },
		async (patch, { bench }) => {
			const build = requireValue(SCALE_MSG_FAMILIES['embedded'])
			const rule = requireValue(SCALE_PATCHES[patch])
			const base = readScaleBase('embedded', patch)
			const steps: Array<{ readonly every: number; readonly spread: number }> = []
			for (const count of [base, 4 * base]) {
				const bytes = rule(build(count))
				expect(driveEveryCall(bytes, 'msg')).toStrictEqual([])
				const every = await bench(`${patch} at ${count}`, () => {
					driveEveryCall(bytes, 'msg')
				}).run({ iterations: ROUNDS, time: 0, warmup: false, throws: true })
				steps.push({
					every: every.latency.p50,
					spread: every.latency.max / every.latency.min - 1,
				})
			}
			const [low, high] = steps.map((step) => step.every)
			const ratio = requireValue(high) / requireValue(low)
			const bar = 4 * (1 + Math.max(...steps.map((step) => step.spread)))
			console.log(
				`embedded ${patch} ${base} to ${4 * base}: ${ratio.toFixed(2)} against ${bar.toFixed(2)}`,
			)
			expect(ratio).toBeLessThanOrEqual(bar)
		},
	)
})
