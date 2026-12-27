import { completeJson } from './llm.js'

/**
 * 真题分析区（国赛新增）：
 *   作者上传真题图片 → 视觉模型提取题目文字（不编造答案）→ 用户核对/修改 →
 *   AI 剖析考点与解题思路 → 举一反三：复用双智能体流水线生成同类型变式题。
 *
 * 设计原则：
 *  - 真题原文来自用户上传的图片（来源可控、有据可查），不依赖"模型记忆真题"；
 *  - 提取阶段明确要求：图片里没有答案/解析就留空，不允许编造；
 *  - 剖析与变式题均为 AI 生成，但变式题仍经过独立审题与修复（与主流程一致）。
 */

const EXAM_TYPES = new Set(['single', 'multiple', 'fill', 'short'])

function toList(value) {
  if (Array.isArray(value)) return value.map((item) => String(item ?? '').trim()).filter(Boolean)
  return String(value ?? '')
    .split(/[,，、;；\n]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

/** 把模型/用户给出的题目整理成统一结构（题型、选项、答案、知识点、难度）。 */
export function normalizeExamQuestion(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}

  const options = (Array.isArray(source.options) ? source.options : [])
    .map((option, index) => {
      if (typeof option === 'string') return { key: String.fromCharCode(65 + index), text: option.trim() }
      return {
        key: String(option?.key ?? String.fromCharCode(65 + index)).trim().toUpperCase(),
        text: String(option?.text ?? option?.content ?? '').trim(),
      }
    })
    .filter((option) => option.text)

  let type = EXAM_TYPES.has(source.type) ? source.type : options.length >= 2 ? 'single' : 'fill'
  if (options.length === 0 && (type === 'single' || type === 'multiple')) type = 'fill'

  let answer = source.answer ?? ''
  if (type === 'multiple') {
    answer = Array.isArray(answer)
      ? answer.map((item) => String(item).trim().toUpperCase()).filter(Boolean)
      : String(answer ?? '')
          .split(/[,，、\s]+/)
          .map((item) => item.trim().toUpperCase())
          .filter(Boolean)
  } else if (type === 'single') {
    answer = String(Array.isArray(answer) ? (answer[0] ?? '') : answer)
      .trim()
      .toUpperCase()
  } else {
    answer = Array.isArray(answer) ? answer.join('|') : String(answer ?? '').trim()
  }

  const difficulty = ['easy', 'medium', 'hard'].includes(source.difficulty) ? source.difficulty : 'medium'

  return {
    stem: String(source.stem ?? '').trim(),
    type,
    options: type === 'single' || type === 'multiple' ? options : [],
    answer,
    explanation: String(source.explanation ?? '').trim(),
    knowledgePoints: toList(source.knowledgePoints).slice(0, 6),
    difficulty,
  }
}

const EXTRACT_SYSTEM = [
  '你是试卷文字识别助手。请把图片中的题目完整提取为 JSON：',
  '{"questions":[{"stem":"题干","type":"single|multiple|fill|short","options":[{"key":"A","text":"..."}],"answer":"","explanation":"","knowledgePoints":["..."]}]}',
  '要求：',
  '1) 只提取图片中实际可见的文字，绝对不要编造；图片里没有答案或解析时，answer、explanation 留空字符串；',
  '2) 题干中的数学公式用 LaTeX 写在 $...$ 里；',
  '3) 把图片里能看到的每一道题都放进 questions 数组，按题号顺序、不要遗漏、不要只挑几道，也不要抄写考试说明/注意事项；',
  '4) 每道题必须包含完整题干和全部选项（选项装进 options：key 为 A/B/C/D），不要截断题干或选项；',
  '5) 只输出 JSON，不要输出其他文字。',
].join('\n')

/** 调视觉模型，从图片中提取题目（题干/题型/选项/答案/解析/知识点）。 */
export async function extractQuestionsFromImage(imageDataUrl, { signal } = {}) {
  const { data, usage, latencyMs } = await completeJson({
    messages: [
      { role: 'system', content: EXTRACT_SYSTEM },
      {
        role: 'user',
        content: [
          { type: 'text', text: '请识别这张图片里的题目，输出 JSON。' },
          { type: 'image_url', image_url: { url: imageDataUrl } },
        ],
      },
    ],
    temperature: 0.1,
    maxTokens: 6000,
    signal,
    label: 'exam-extract',
  })

  const rawQuestions = Array.isArray(data?.questions) ? data.questions : []
  const questions = rawQuestions
    .map(normalizeExamQuestion)
    .filter((question) => question.stem.length >= 4)

  return { questions, usage, latencyMs }
}

const ANALYZE_SYSTEM = [
  '你是一位资深教研员。请对下面这道真题做「真题剖析」，输出 JSON：',
  '{"examPoints":["考查知识点"],"ability":"考查的能力层级（如：理解/应用/综合）","difficulty":"易|中|难",',
  '"thinkingSteps":["解题思路的分步要点"],"commonMistakes":["常见错误与原因"],"variantDirections":["可以怎样举一反三出变式题"]}',
  '要求：内容具体、紧扣这道题；每题给出 2-4 条要点；只输出 JSON。',
].join('\n')

/** AI 剖析一道真题：考点、能力、难度、解题思路、易错点、变式方向。 */
export async function analyzeExamQuestion(question, { signal } = {}) {
  const optionText = (question.options ?? []).map((option) => `${option.key}. ${option.text}`).join('；')
  const answerText = Array.isArray(question.answer) ? question.answer.join('') : String(question.answer ?? '')
  const prompt = [
    `题干：${question.stem}`,
    optionText ? `选项：${optionText}` : '',
    answerText ? `参考答案：${answerText}` : '（图片与文字中未给出答案，可在剖析中说明解题要点，但不要编造答案）',
    question.explanation ? `参考解析：${question.explanation}` : '',
    question.knowledgePoints?.length ? `已有知识点标注：${question.knowledgePoints.join('、')}` : '',
    '请输出这道题的剖析 JSON。',
  ]
    .filter(Boolean)
    .join('\n')

  const { data, usage, latencyMs } = await completeJson({
    messages: [
      { role: 'system', content: ANALYZE_SYSTEM },
      { role: 'user', content: prompt },
    ],
    temperature: 0.3,
    maxTokens: 1600,
    signal,
    label: 'exam-analyze',
  })

  const difficultyText = String(data?.difficulty ?? '').trim()
  const difficulty =
    difficultyText.includes('易') ? 'easy' : difficultyText.includes('难') ? 'hard' : difficultyText.includes('中') ? 'medium' : question.difficulty

  return {
    analysis: {
      examPoints: toList(data?.examPoints).slice(0, 8),
      ability: String(data?.ability ?? '').trim(),
      difficulty,
      thinkingSteps: toList(data?.thinkingSteps).slice(0, 8),
      commonMistakes: toList(data?.commonMistakes).slice(0, 8),
      variantDirections: toList(data?.variantDirections).slice(0, 8),
      analyzedAt: new Date().toISOString(),
    },
    usage,
    latencyMs,
  }
}

/** 依据真题生成「举一反三」变式题的试卷规格（复用双智能体流水线）。 */
export function buildExamVariantSpec(item) {
  const type = EXAM_TYPES.has(item?.type) ? item.type : 'single'
  const topic = item?.knowledgePoints?.[0] || '本题考点'
  const optionText = (item?.options ?? []).map((option) => `${option.key}. ${option.text}`).join('；')
  const answerText = Array.isArray(item?.answer) ? item.answer.join('') : String(item?.answer ?? '')

  const extra = [
    '这是对一道真题的举一反三：请围绕同一考点出 3 道同类型变式题，题干情境或数据要有变化，不要照抄原题。',
    `原题题干：${String(item?.stem ?? '').slice(0, 220)}`,
    optionText ? `原题选项：${optionText.slice(0, 200)}` : '',
    answerText ? `原题答案：${answerText.slice(0, 80)}` : '',
  ]
    .filter(Boolean)
    .join('；')

  return {
    subject: '真题举一反三',
    topic,
    count: 3,
    totalPoints: 30,
    difficulty: item?.difficulty ?? 'medium',
    types: type === 'short' ? ['single', 'fill'] : [type === 'multiple' ? 'multiple' : type],
    extra,
  }
}
