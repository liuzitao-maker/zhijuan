import test from 'node:test'
import assert from 'node:assert/strict'
import {
  FIRST_REVIEW_MINUTES,
  MASTER_STREAK,
  SECOND_REVIEW_HOURS,
  intervalHoursFor,
  rankMistakes,
  recommendKnowledgePoints,
  reviewState,
} from '../server/review.js'

const NOW = Date.parse('2026-12-18T12:00:00.000Z')
const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

function makeItem(overrides = {}) {
  return {
    id: 'mistake-1',
    knowledgePoint: '函数极限',
    question: { knowledgePoint: '函数极限', stem: '示例题干', type: 'single' },
    wrongCount: 1,
    correctStreak: 0,
    mastered: false,
    firstWrongAt: new Date(NOW).toISOString(),
    lastWrongAt: new Date(NOW).toISOString(),
    lastPracticedAt: null,
    ...overrides,
  }
}

function isoBefore(minutes) {
  return new Date(NOW - minutes * MINUTE).toISOString()
}

test('刚做错的题处于冷却期：不立即推荐重练', () => {
  const state = reviewState(makeItem({ firstWrongAt: isoBefore(1), lastWrongAt: isoBefore(1) }), NOW)
  assert.equal(state.state, 'cooling')
  assert.equal(state.mastered, false)
  assert.ok(state.retention > 90, '刚做错时记忆保持率应该很高')
  assert.match(state.reason, /分钟后复习|小时后复习/)
})

test('超过首次复习间隔（20 分钟）后进入推荐，保持率下降、优先级大于 0', () => {
  const item = makeItem({ firstWrongAt: isoBefore(30), lastWrongAt: isoBefore(30) })
  const state = reviewState(item, NOW)
  assert.equal(state.state, 'due')
  assert.ok(state.retention < 50)
  assert.ok(state.priority > 0)
  assert.match(state.reason, /记忆保持率/)
})

test('遗忘间隔：连续答对 0 次为 20 分钟，连续答对 1 次拉长到 1 天，连续答对 2 次视为掌握', () => {
  assert.equal(intervalHoursFor(0), FIRST_REVIEW_MINUTES / 60)
  assert.equal(intervalHoursFor(1), SECOND_REVIEW_HOURS)
  assert.equal(MASTER_STREAK, 2)

  const touchedAt = isoBefore(2 * 60) // 2 小时前
  const streakOne = {
    correctStreak: 1,
    firstWrongAt: touchedAt,
    lastPracticedAt: touchedAt,
    lastWrongAt: touchedAt,
  }
  const coolingOne = reviewState(makeItem(streakOne), NOW)
  assert.equal(coolingOne.state, 'cooling')

  const laterThanOneDay = NOW + 23 * HOUR // 距上次练习 25 小时，超过 1 天间隔
  const dueOne = reviewState(makeItem(streakOne), laterThanOneDay)
  assert.equal(dueOne.state, 'due')

  const mastered = reviewState(
    makeItem({ correctStreak: 2, mastered: true, masteredAt: new Date(NOW).toISOString() }),
    NOW,
  )
  assert.equal(mastered.state, 'mastered')
  assert.equal(mastered.priority, 0)
})

test('排序：到期题按优先级优先，其次冷却中；已掌握排最后', () => {
  const oldWrong = makeItem({
    id: 'old',
    firstWrongAt: isoBefore(3 * 24 * 60),
    lastWrongAt: isoBefore(3 * 24 * 60),
    wrongCount: 3,
  })
  const recentButDue = makeItem({
    id: 'due',
    firstWrongAt: isoBefore(90),
    lastWrongAt: isoBefore(90),
  })
  const fresh = makeItem({ id: 'fresh', firstWrongAt: isoBefore(1), lastWrongAt: isoBefore(1) })
  const mastered = makeItem({
    id: 'mastered',
    correctStreak: 2,
    mastered: true,
    masteredAt: new Date(NOW).toISOString(),
  })

  const ranked = rankMistakes([mastered, fresh, recentButDue, oldWrong], NOW)
  assert.deepEqual(ranked.map((item) => item.id), ['old', 'due', 'fresh', 'mastered'])
  assert.ok(ranked[0].review.priority > ranked[1].review.priority)
})

test('同一错题多次答错后，优先级高于同样久但只错一次的题', () => {
  const sameAge = isoBefore(2 * HOUR)
  const once = makeItem({ id: 'once', firstWrongAt: sameAge, lastWrongAt: sameAge, wrongCount: 1 })
  const many = makeItem({ id: 'many', firstWrongAt: sameAge, lastWrongAt: sameAge, wrongCount: 4 })
  const ranked = rankMistakes([once, many], NOW)
  assert.equal(ranked[0].id, 'many')
  assert.ok(ranked[0].review.priority > ranked[1].review.priority)
})

test('按知识点聚合推荐：只推荐有到期错题的知识点，按优先级之和排序', () => {
  const items = [
    makeItem({
      id: 'a1',
      knowledgePoint: '函数极限',
      firstWrongAt: isoBefore(2 * 24 * 60),
      lastWrongAt: isoBefore(2 * 24 * 60),
    }),
    makeItem({
      id: 'a2',
      knowledgePoint: '函数极限',
      firstWrongAt: isoBefore(2 * 24 * 60),
      lastWrongAt: isoBefore(2 * 24 * 60),
    }),
    makeItem({ id: 'b1', knowledgePoint: '函数连续', firstWrongAt: isoBefore(40), lastWrongAt: isoBefore(40) }),
    makeItem({ id: 'c1', knowledgePoint: '导数与微分', firstWrongAt: isoBefore(1), lastWrongAt: isoBefore(1) }),
  ]
  const ranked = rankMistakes(items, NOW)
  const recs = recommendKnowledgePoints(ranked, 3)
  assert.equal(recs[0].knowledgePoint, '函数极限')
  assert.equal(recs[0].dueCount, 2)
  assert.equal(recs[0].pendingCount, 2)
  assert.ok(recs.some((rec) => rec.knowledgePoint === '函数连续'))
  assert.equal(recs.some((rec) => rec.knowledgePoint === '导数与微分'), false, '冷却中的知识点不进入推荐')
})
