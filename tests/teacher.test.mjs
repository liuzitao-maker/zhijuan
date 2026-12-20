import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildTeacherReview,
  canStudentAnswer,
  teacherStatusOf,
} from '../server/teacher-policy.js'

test('旧数据（无 teacherReview 字段）视为已通过，避免省赛版本数据全部被拦', () => {
  assert.equal(teacherStatusOf({}), 'approved')
  assert.equal(teacherStatusOf({ teacherReview: null }), 'approved')
  assert.equal(canStudentAnswer({}), true)
})

test('新生成的试卷为待审核，学生不可作答；通过后放行，退回后不可作答', () => {
  const pending = { teacherReview: { status: 'pending' } }
  assert.equal(teacherStatusOf(pending), 'pending')
  assert.equal(canStudentAnswer(pending), false)

  const approved = { teacherReview: { status: 'approved' } }
  assert.equal(canStudentAnswer(approved), true)

  const rejected = { teacherReview: { status: 'rejected', comment: '第 3 题答案有误' } }
  assert.equal(canStudentAnswer(rejected), false)
})

test('教师审核动作：通过可无意见；退回必须填写原因', () => {
  assert.deepEqual(buildTeacherReview('approve', ''), { status: 'approved', comment: '' })
  assert.deepEqual(buildTeacherReview('approve', '  题目质量不错  '), {
    status: 'approved',
    comment: '题目质量不错',
  })
  assert.deepEqual(buildTeacherReview('reject', '第 3 题答案有误'), {
    status: 'rejected',
    comment: '第 3 题答案有误',
  })
  assert.throws(() => buildTeacherReview('reject', '   '), /退回试卷需要填写原因/)
  assert.throws(() => buildTeacherReview('unknown', 'x'), /action 必须为 approve 或 reject/)
})
