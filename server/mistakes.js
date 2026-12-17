import { store } from './store.js'
import { MASTER_STREAK, rankMistakes, recommendKnowledgePoints } from './review.js'

/**
 * 错题本业务逻辑。
 *
 * 设计要点：
 *  - 错题「快照」保存整道题（题干/选项/答案/解析/分值），因此原试卷被删除也不影响复习；
 *  - 入库条件：一次作答里没有拿满分的题（含多选漏选、简答部分得分）—— 没满分就是"还没掌握"；
 *  - 连续答对 2 次后标记为已掌握（mastered），从「待巩固」移出，但保留记录可回看；
 *  - 重练时以错题 id 作为题号，避免不同试卷的同名题号（q1）撞车。
 */

const MAX_MISTAKES = 800

export function mistakeKey(paperId, questionId) {
  return `${paperId}:${questionId}`
}

function snapshotQuestion(question) {
  return {
    id: question.id,
    type: question.type,
    knowledgePoint: question.knowledgePoint,
    difficulty: question.difficulty,
    stem: question.stem,
    options: question.options ?? [],
    answer: question.answer,
    explanation: question.explanation,
    points: question.points,
  }
}

/**
 * 一次普通作答提交后，把没拿满分的题记入错题本。
 * 同一道题再次做错：错误次数 +1、连续答对清零、重新打开。
 * @returns {Promise<number>} 本次记录/更新的错题数量
 */
export async function recordMistakesFromAttempt(paper, attempt) {
  const results = Array.isArray(attempt?.results) ? attempt.results : []
  if (results.length === 0) return 0

  const list = await store.listMistakes()
  const byKey = new Map(list.map((item) => [item.key, item]))
  // 用作答发生的时间作为"做错时间"：既贴合正常提交，也让历史回填的冷却/到期状态正确
  const now = attempt?.createdAt ?? new Date().toISOString()
  let changed = 0

  for (const result of results) {
    // 待复核说明批改本身失败，不当作"学生做错"
    if (result.verdict === '待复核') continue
    if (Number(result.score) >= Number(result.maxScore) - 0.01) continue

    const question = (paper.questions ?? []).find((item) => item.id === result.questionId)
    if (!question) continue

    const key = mistakeKey(paper.id, question.id)
    const existing = byKey.get(key)

    if (existing) {
      existing.wrongCount = (existing.wrongCount ?? 1) + 1
      existing.correctStreak = 0
      existing.mastered = false
      existing.masteredAt = null
      existing.lastWrongAt = now
      existing.lastScore = result.score
      existing.lastMaxScore = result.maxScore
      existing.question = snapshotQuestion(question)
      existing.paperTitle = paper.title
      existing.subject = paper.subject
      existing.knowledgePoint = question.knowledgePoint || '未分类'
    } else {
      const item = {
        id: store.newId('mistake'),
        key,
        paperId: paper.id,
        paperTitle: paper.title,
        subject: paper.subject,
        questionId: question.id,
        knowledgePoint: question.knowledgePoint || '未分类',
        question: snapshotQuestion(question),
        wrongCount: 1,
        correctStreak: 0,
        mastered: false,
        masteredAt: null,
        firstWrongAt: now,
        lastWrongAt: now,
        lastPracticedAt: null,
        lastScore: result.score,
        lastMaxScore: result.maxScore,
        practiceCount: 0,
        createdAt: now,
      }
      list.unshift(item)
      byKey.set(key, item)
    }
    changed += 1
  }

  if (changed > 0) await store.saveMistakes(list.slice(0, MAX_MISTAKES))
  return changed
}

/**
 * 组装一次重练：按模式挑选错题，并把题号换成错题 id。
 * mode: 'recommended'（按遗忘曲线推荐）| 'all' | 'knowledgePoint' | 'item'
 */
export async function buildPractice({ mode = 'recommended', knowledgePoint = '', itemId = '', limit = 10 } = {}) {
  const ranked = rankMistakes(await store.listMistakes())
  const pending = ranked.filter((item) => !item.mastered)

  let picked = []
  if (itemId) {
    picked = pending.filter((item) => item.id === itemId)
  } else if (mode === 'knowledgePoint') {
    picked = pending.filter((item) => (item.knowledgePoint || '未分类') === knowledgePoint)
  } else if (mode === 'all') {
    picked = pending
  } else {
    const due = pending.filter((item) => item.review.state === 'due')
    // 没有到期的题时，允许退回到全部待巩固错题，避免"无题可练"
    picked = due.length > 0 ? due : pending
  }

  const max = Math.min(20, Math.max(1, Number(limit) || 10))
  picked = picked.slice(0, max)

  return picked.map((item) => ({
    id: item.id,
    knowledgePoint: item.knowledgePoint || item.question?.knowledgePoint || '未分类',
    wrongCount: item.wrongCount,
    correctStreak: item.correctStreak,
    review: item.review,
    // 以错题 id 作为本轮练习的题号，避免不同试卷的 q1 撞号
    question: { ...item.question, id: item.id },
  }))
}

/**
 * 把重练结果应用到错题本：
 *  - 满分：连续答对 +1；达到 2 次 → 已掌握，自动移出待巩固列表
 *  - 未满分：连续答对清零、错误次数 +1
 *  - 待复核：不动进度（批改失败不应惩罚学生）
 */
export async function applyPracticeResults(results, now = Date.now()) {
  const list = await store.listMistakes()
  const byId = new Map(list.map((item) => [item.id, item]))
  const nowIso = new Date(now).toISOString()
  const outcomes = []
  let changed = 0

  for (const result of results ?? []) {
    const item = byId.get(result.itemId)
    if (!item || item.mastered) continue

    const outcome = {
      itemId: item.id,
      questionId: item.id,
      score: Number(result.score) || 0,
      maxScore: Number(result.maxScore) || 0,
      verdict: String(result.verdict ?? ''),
      feedback: String(result.feedback ?? ''),
      correctStreak: item.correctStreak,
      mastered: item.mastered,
      wrongCount: item.wrongCount,
    }

    if (result.verdict === '待复核') {
      outcome.pending = true
      outcomes.push(outcome)
      continue
    }

    item.practiceCount = (item.practiceCount ?? 0) + 1
    item.lastPracticedAt = nowIso
    item.lastScore = outcome.score
    item.lastMaxScore = outcome.maxScore

    if (outcome.score >= outcome.maxScore - 0.01) {
      item.correctStreak = Math.min(MASTER_STREAK, (item.correctStreak ?? 0) + 1)
      if (item.correctStreak >= MASTER_STREAK) {
        item.mastered = true
        item.masteredAt = nowIso
        item.masteryMethod = 'streak'
      }
    } else {
      item.correctStreak = 0
      item.wrongCount = (item.wrongCount ?? 1) + 1
      item.lastWrongAt = nowIso
    }

    outcome.correctStreak = item.correctStreak
    outcome.mastered = item.mastered
    outcome.wrongCount = item.wrongCount
    changed += 1
    outcomes.push(outcome)
  }

  if (changed > 0) await store.saveMistakes(list)
  return outcomes
}

/**
 * 保存某道错题的同类题（变式题）。题目 id 统一改为 v1、v2…，避免和原卷题号冲突。
 */
export async function saveVariant(itemId, { questions, reviewPassed, rounds, totalPoints }) {
  const list = await store.listMistakes()
  const item = list.find((entry) => entry.id === itemId)
  if (!item) return null
  item.variant = {
    questions: (questions ?? []).map((question, index) => ({ ...question, id: `v${index + 1}` })),
    totalPoints,
    reviewPassed: Boolean(reviewPassed),
    rounds: Number(rounds) || 1,
    generatedAt: new Date().toISOString(),
  }
  await store.saveMistakes(list)
  return item
}

/**
 * 应用同类题结果：
 *  - 通过（得分率 ≥ 80%）→ 判定掌握，移出错题本，masteryMethod = 'variant'
 *  - 未通过 → 留在错题本：连续答对清零、重置冷却时间，回炉重练
 */
export async function applyVariantResult(itemId, { score, totalPoints, accuracy, passed }, now = Date.now()) {
  const list = await store.listMistakes()
  const item = list.find((entry) => entry.id === itemId)
  if (!item) return null
  const nowIso = new Date(now).toISOString()

  item.practiceCount = (item.practiceCount ?? 0) + 1
  item.lastPracticedAt = nowIso
  item.variantAttempts = (item.variantAttempts ?? 0) + 1
  item.lastVariant = { score, totalPoints, accuracy, passed, at: nowIso }

  if (passed) {
    item.mastered = true
    item.masteredAt = nowIso
    item.masteryMethod = 'variant'
    item.correctStreak = Math.max(item.correctStreak ?? 0, 1)
  } else {
    item.correctStreak = 0
    item.lastWrongAt = nowIso
  }

  await store.saveMistakes(list)
  return item
}

/** 错题本总览：待巩固列表（已按复习优先级排序）+ 已掌握归档 + 统计 + 知识点推荐。 */
export async function listMistakesOverview(now = Date.now()) {
  const ranked = rankMistakes(await store.listMistakes(), now)
  const pending = ranked.filter((item) => !item.mastered)
  const mastered = ranked.filter((item) => item.mastered)
  const due = pending.filter((item) => item.review.state === 'due')
  return {
    items: pending,
    mastered: mastered.slice(0, 30),
    stats: {
      pending: pending.length,
      due: due.length,
      cooling: pending.length - due.length,
      mastered: mastered.length,
    },
    recommendations: recommendKnowledgePoints(ranked, 3),
    generatedAt: new Date(now).toISOString(),
  }
}

let backfillChecked = false

/**
 * 旧数据迁移：新功能上线前已经做过的作答里也有错题。
 * 首次访问错题本时，把它们补录进来（仅当错题本为空时执行一次）。
 */
export async function ensureMistakesBackfilled() {
  if (backfillChecked) return
  backfillChecked = true
  const existing = await store.listMistakes()
  if (existing.length > 0) return

  const summaries = await store.listAttempts()
  if (summaries.length === 0) return

  // listAttempts 按时间倒序；这里按时间正序回放，保证"最近一次出错"的字段正确
  for (const summary of [...summaries].reverse()) {
    const [attempt, paper] = await Promise.all([store.getAttempt(summary.id), store.getPaper(summary.paperId)])
    if (!attempt || !paper) continue
    await recordMistakesFromAttempt(paper, attempt)
  }
}
