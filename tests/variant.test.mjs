import test from 'node:test'
import assert from 'node:assert/strict'
import {
  VARIANT_COUNT,
  VARIANT_PASS_RATIO,
  buildVariantSpec,
  isVariantPassed,
} from '../server/variant-policy.js'

test('同类题规格：3 道题、同一知识点、带上原题用于避免重复', () => {
  const spec = buildVariantSpec({
    subject: '高等数学',
    knowledgePoint: '函数极限的计算',
    question: { type: 'fill', difficulty: 'medium', stem: '求极限 lim(x→0) sinx/x' },
  })
  assert.equal(spec.count, VARIANT_COUNT)
  assert.equal(spec.topic, '函数极限的计算')
  assert.equal(spec.subject, '高等数学')
  assert.deepEqual(spec.types, ['fill'])
  assert.equal(spec.totalPoints, 30)
  assert.match(spec.extra, /函数极限的计算/)
  assert.match(spec.extra, /不要照抄原题/)
  assert.match(spec.extra, /lim\(x→0\)/)
})

test('原题是简答题时，同类题改用单选 + 填空验证（避免每道都走模型批改）', () => {
  const spec = buildVariantSpec({
    subject: '高等数学',
    knowledgePoint: '函数连续',
    question: { type: 'short', difficulty: 'hard', stem: '讨论函数的连续性' },
  })
  assert.deepEqual(spec.types, ['single', 'fill'])
  assert.equal(spec.difficulty, 'hard')
})

test('同类题通过标准：得分率 ≥ 80%', () => {
  assert.equal(VARIANT_PASS_RATIO, 0.8)
  assert.equal(isVariantPassed(30, 30), true)
  assert.equal(isVariantPassed(24, 30), true, '24/30 = 80% 应通过')
  assert.equal(isVariantPassed(25, 30), true)
  assert.equal(isVariantPassed(23.5, 30), false, '23.5/30 ≈ 78.3% 不通过')
  assert.equal(isVariantPassed(20, 30), false)
  assert.equal(isVariantPassed(0, 0), false, '总分为 0 时不通过')
})
