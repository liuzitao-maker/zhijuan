/**
 * 教师人工审核（人机协同的第三道关）。
 *
 * 双智能体互检能挡住大部分错误，但两个 AI 仍可能一起错。
 * 所以 AI 出题 → AI 审题之后，再加一道「教师人工审核」：教师通过后学生才能作答。
 *
 * 兼容规则：旧数据（省赛版本生成的试卷）没有 teacherReview 字段，一律视为已通过，
 * 只有教师端上线后新生成的试卷才进入「待审核」。
 */

export const TEACHER_STATUSES = ['pending', 'approved', 'rejected']

/** 试卷当前的教师审核状态；旧数据缺省视为已通过。 */
export function teacherStatusOf(paper) {
  const status = paper?.teacherReview?.status
  return TEACHER_STATUSES.includes(status) ? status : 'approved'
}

/** 学生是否可以作答：必须已通过教师审核。 */
export function canStudentAnswer(paper) {
  return teacherStatusOf(paper) === 'approved'
}

/** 校验并规范化教师审核动作；退回必须填写原因。 */
export function buildTeacherReview(action, comment) {
  if (action !== 'approve' && action !== 'reject') {
    throw new Error('action 必须为 approve 或 reject')
  }
  const text = String(comment ?? '').trim().slice(0, 500)
  if (action === 'reject' && !text) {
    throw new Error('退回试卷需要填写原因，方便出题方修改')
  }
  return { status: action === 'approve' ? 'approved' : 'rejected', comment: text }
}
