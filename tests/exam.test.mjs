import test from 'node:test'
import assert from 'node:assert/strict'
import { buildExamVariantSpec, normalizeExamQuestion } from '../server/exam.js'

test('normalizeExamQuestion：字符串选项自动补 A/B/C/D 键，答案统一大写', () => {
  const q = normalizeExamQuestion({
    stem: '极限 $\\lim_{x\\to 0}\\frac{\\sin x}{x}$ 的值为（ ）',
    type: 'single',
    options: ['0', '1', '2', '3'],
    answer: 'b',
    knowledgePoints: ['函数极限'],
  })
  assert.equal(q.type, 'single')
  assert.deepEqual(q.options.map((o) => o.key), ['A', 'B', 'C', 'D'])
  assert.equal(q.answer, 'B')
  assert.deepEqual(q.knowledgePoints, ['函数极限'])
})

test('normalizeExamQuestion：没有选项的"单选"降级为填空；答案数组用 | 连接', () => {
  const q = normalizeExamQuestion({
    stem: '计算极限 $\\lim_{x\\to0}(1+\\frac{1}{x})^{3x}$',
    type: 'single',
    options: [],
    answer: ['2', '2.0'],
  })
  assert.equal(q.type, 'fill')
  assert.equal(q.answer, '2|2.0')
  assert.deepEqual(q.options, [])
})

test('normalizeExamQuestion：多选答案支持字符串与数组', () => {
  const fromString = normalizeExamQuestion({
    stem: '下列说法正确的是（ ）',
    type: 'multiple',
    options: [
      { key: 'A', text: '甲' },
      { key: 'B', text: '乙' },
      { key: 'C', text: '丙' },
    ],
    answer: 'a、c',
  })
  assert.deepEqual(fromString.answer, ['A', 'C'])

  const fromArray = normalizeExamQuestion({ stem: '下列说法正确的是（ ）', type: 'multiple', options: fromString.options, answer: ['B', 'c'] })
  assert.deepEqual(fromArray.answer, ['B', 'C'])
})

test('normalizeExamQuestion：知识点可以是字符串，答案为空的题型保持空字符串（不编造）', () => {
  const q = normalizeExamQuestion({
    stem: '证明函数 $f(x)=\\sin x$ 在 $x=0$ 处连续',
    type: 'short',
    answer: '',
    explanation: '',
    knowledgePoints: '函数连续、极限定义',
  })
  assert.equal(q.answer, '')
  assert.equal(q.explanation, '')
  assert.deepEqual(q.knowledgePoints, ['函数连续', '极限定义'])
})

test('buildExamVariantSpec：围绕原题考点出 3 道同类型题，携带原题防照抄', () => {
  const spec = buildExamVariantSpec({
    stem: '求极限 lim(x→0) sin3x/x',
    type: 'single',
    difficulty: 'medium',
    options: [
      { key: 'A', text: '0' },
      { key: 'B', text: '1' },
      { key: 'C', text: '3' },
    ],
    answer: 'C',
    knowledgePoints: ['函数极限'],
  })
  assert.equal(spec.subject, '真题举一反三')
  assert.equal(spec.topic, '函数极限')
  assert.equal(spec.count, 3)
  assert.equal(spec.totalPoints, 30)
  assert.deepEqual(spec.types, ['single'])
  assert.match(spec.extra, /不要照抄原题/)
  assert.match(spec.extra, /原题题干/)
  assert.match(spec.extra, /原题答案：C/)
})

test('buildExamVariantSpec：原题是简答题时用单选+填空验证（避免三道简答都走模型批改）', () => {
  const spec = buildExamVariantSpec({
    stem: '讨论函数在某点的连续性',
    type: 'short',
    difficulty: 'hard',
    options: [],
    answer: '',
    knowledgePoints: ['函数的连续性'],
  })
  assert.deepEqual(spec.types, ['single', 'fill'])
  assert.equal(spec.difficulty, 'hard')
  assert.equal(spec.topic, '函数的连续性')
})
