/**
 * 同类题（变式题）巩固策略。
 *
 * 用户反馈：「不要只记住这一道题，而是要学会这个知识点。」
 * 所以掌握判定从「同一道题反复做对」升级为「答对原题 + 同知识点换题也能做对」：
 *  - 原题重练拿满分 → 解锁同类题（同一知识点，换题干/数据出 3 道）
 *  - 同类题得分率 ≥ 80%（3 题至少对 2 题）→ 判定掌握，直接把错题移出错题本
 *  - 同类题没通过 → 留在错题本，连续答对清零，回炉重练
 *  - 兜底：同类题生成失败时，仍保留「原题连续答对 2 次即掌握」的旧规则，避免流程卡死
 */

export const VARIANT_COUNT = 3
export const VARIANT_PASS_RATIO = 0.8

/** 依据错题生成"同类题"的试卷规格（复用双智能体流水线）。 */
export function buildVariantSpec(item) {
  const question = item?.question ?? {}
  const type = ['single', 'multiple', 'fill', 'short'].includes(question.type) ? question.type : 'single'
  const count = VARIANT_COUNT
  const totalPoints = count * 10
  const topic = String(item?.knowledgePoint || question.knowledgePoint || '').trim() || '该知识点'
  const originalStem = String(question.stem ?? '').trim().slice(0, 160)

  return {
    subject: String(item?.subject || '通用').trim() || '通用',
    topic,
    count,
    totalPoints,
    difficulty: ['easy', 'medium', 'hard'].includes(question.difficulty) ? question.difficulty : 'medium',
    // 原题是简答题时，同类题用单选+填空验证，避免三道简答都要模型批改（更稳、更快、更省）
    types: type === 'short' ? ['single', 'fill'] : [type],
    extra:
      `这是针对错题的知识点巩固：请围绕同一知识点「${topic}」出 ${count} 道变式题，` +
      `题干情境或数据要有变化，不要照抄原题。` +
      (originalStem ? `原题题干（仅供参考，不要重复）：${originalStem}` : ''),
  }
}

/** 同类题是否通过：得分率 ≥ 80%。 */
export function isVariantPassed(score, totalPoints, ratio = VARIANT_PASS_RATIO) {
  const total = Number(totalPoints)
  if (!Number.isFinite(total) || total <= 0) return false
  return Number(score) + 1e-9 >= total * ratio
}
