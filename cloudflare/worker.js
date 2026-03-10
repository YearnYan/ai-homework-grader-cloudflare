import OpenAI from "openai";
import { buildBatchUserPrompt, buildSystemPrompt, PROMPT_CONSTANTS } from "../server/prompt.js";

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization"
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: JSON_HEADERS
  });
}

function getRuntimeConfig(env) {
  return {
    baseUrl: env.OPENAI_BASE_URL || "https://api.linapi.net/v1",
    model: env.OPENAI_MODEL || "gemini-3-flash-preview",
    maxBatchSize: Number(env.GRADE_BATCH_SIZE || 4),
    maxConcurrency: Number(env.GRADE_CONCURRENCY || 2)
  };
}

function createClient(env, config) {
  const apiKey = env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("未配置 OPENAI_API_KEY");
  }

  return new OpenAI({
    apiKey,
    baseURL: config.baseUrl
  });
}

function isDataUrl(value) {
  return typeof value === "string" && value.startsWith("data:image/");
}

function normalizePages(pages = []) {
  const normalized = [];

  pages.forEach((item, index) => {
    const pageIndex = index + 1;
    if (typeof item === "string" && isDataUrl(item)) {
      normalized.push({
        dataUrl: item,
        label: `第${pageIndex}页`,
        pageIndex
      });
      return;
    }

    if (item && typeof item === "object" && isDataUrl(item.dataUrl)) {
      normalized.push({
        dataUrl: item.dataUrl,
        label: String(item.pageLabel || item.label || `第${pageIndex}页`),
        pageIndex
      });
    }
  });

  return normalized;
}

function buildPageLookup(normalizedPages) {
  const indexToLabel = new Map();
  const labelToIndex = new Map();

  normalizedPages.forEach((page) => {
    indexToLabel.set(page.pageIndex, page.label);
    if (!labelToIndex.has(page.label)) {
      labelToIndex.set(page.label, page.pageIndex);
    }
  });

  return {
    indexToLabel,
    labelToIndex
  };
}

function chunkArray(list, chunkSize) {
  const size = Math.max(1, chunkSize);
  const chunks = [];
  for (let index = 0; index < list.length; index += size) {
    chunks.push(list.slice(index, index + size));
  }
  return chunks;
}

function stripCodeFence(text) {
  if (!text) return "";
  const trimmed = text.trim();
  if (!trimmed.startsWith("```")) return trimmed;
  return trimmed
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

function extractJsonString(rawText) {
  const text = stripCodeFence(rawText);
  if (!text) return "";
  if (text.startsWith("{") && text.endsWith("}")) return text;

  const start = text.indexOf("{");
  if (start === -1) return "";

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
      continue;
    }

    if (char === "{") {
      depth += 1;
      continue;
    }

    if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }

  return "";
}

function normalizeDecision(decision) {
  if (!decision) return "partial";
  const value = String(decision).toLowerCase().trim();
  if (value === "correct" || value === "wrong" || value === "partial") return value;
  if (["对", "正确", "right", "true"].includes(value)) return "correct";
  if (["错", "错误", "false"].includes(value)) return "wrong";
  return "partial";
}

function normalizeNumber(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Number(num.toFixed(2));
}

function normalizePositiveInt(value, fallback = null) {
  if (value === null || value === undefined || value === "") return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const intNum = Math.floor(num);
  if (intNum <= 0) return fallback;
  return intNum;
}

function normalizeUnitNumber(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  if (num < 0 || num > 1) return null;
  return Number(num.toFixed(4));
}

function sanitizeText(value, fallback) {
  const text = String(value || "").trim();
  return text || fallback;
}

function sanitizeAnswerRegion(region) {
  if (!region || typeof region !== "object") return null;
  const x = normalizeUnitNumber(region.x);
  const y = normalizeUnitNumber(region.y);
  const width = normalizeUnitNumber(region.width);
  const height = normalizeUnitNumber(region.height);
  if (x === null || y === null || width === null || height === null) {
    return null;
  }

  const maxWidth = Number((1 - x).toFixed(4));
  const maxHeight = Number((1 - y).toFixed(4));
  const safeWidth = Math.max(0.03, Math.min(width, maxWidth));
  const safeHeight = Math.max(0.03, Math.min(height, maxHeight));

  return {
    x,
    y,
    width: Number(safeWidth.toFixed(4)),
    height: Number(safeHeight.toFixed(4))
  };
}

function resolvePageSource(question, batchPages, globalLookup) {
  const batchPageIndexSet = new Set(batchPages.map((item) => item.pageIndex));
  let sourcePageIndex = normalizePositiveInt(question?.sourcePageIndex);
  let sourcePageLabel = String(question?.sourcePageLabel || "").trim();

  if (sourcePageIndex !== null && !batchPageIndexSet.has(sourcePageIndex)) {
    sourcePageIndex = null;
  }

  if (!sourcePageIndex && sourcePageLabel) {
    const fromLabel = globalLookup.labelToIndex.get(sourcePageLabel);
    if (fromLabel && batchPageIndexSet.has(fromLabel)) {
      sourcePageIndex = fromLabel;
    }
  }

  if (!sourcePageLabel && sourcePageIndex) {
    sourcePageLabel = globalLookup.indexToLabel.get(sourcePageIndex) || "";
  }

  if (!sourcePageIndex && !sourcePageLabel && batchPages.length > 0) {
    sourcePageIndex = batchPages[0].pageIndex;
    sourcePageLabel = batchPages[0].label;
  }

  return {
    sourcePageIndex,
    sourcePageLabel
  };
}

function sanitizeQuestion(question, index, batchPages, globalLookup) {
  const decision = normalizeDecision(question?.decision);
  const fullScoreRaw = normalizeNumber(question?.fullScore, null);
  const fullScore = fullScoreRaw !== null && fullScoreRaw < 0 ? null : fullScoreRaw;
  let score = normalizeNumber(question?.score, 0);
  score = Math.max(0, score);
  if (fullScore !== null) {
    score = Math.min(score, fullScore);
  }

  const knowledgePoints = Array.isArray(question?.knowledgePoints)
    ? question.knowledgePoints
        .map((item) => String(item || "").trim())
        .filter(Boolean)
        .slice(0, 8)
    : [];

  let remark = String(question?.remark || "").trim();
  if (!remark && fullScore === null) {
    remark = PROMPT_CONSTANTS.REQUIRED_REMARK;
  }
  if (fullScore === null && !remark.includes(PROMPT_CONSTANTS.REQUIRED_REMARK)) {
    remark = `${remark ? `${remark}；` : ""}${PROMPT_CONSTANTS.REQUIRED_REMARK}`;
  }

  const pageSource = resolvePageSource(question, batchPages, globalLookup);
  const questionSummary = sanitizeText(question?.questionSummary, "题干信息提取不足");

  return {
    questionNo: sanitizeText(question?.questionNo, `未标号-${index + 1}`),
    questionSummary,
    originalQuestionText: sanitizeText(question?.originalQuestionText, questionSummary),
    studentAnswerText: sanitizeText(question?.studentAnswerText, "未提取"),
    subject: sanitizeText(question?.subject, "未识别"),
    sourcePageIndex: pageSource.sourcePageIndex,
    sourcePageLabel: pageSource.sourcePageLabel || "未识别来源",
    answerRegion: sanitizeAnswerRegion(question?.answerRegion),
    decision,
    score,
    fullScore,
    deductionReason: sanitizeText(question?.deductionReason, "无"),
    knowledgePoints,
    evidenceSnippet: sanitizeText(question?.evidenceSnippet, "未提取"),
    remark: remark || "无"
  };
}

function parseBatchResponse(rawText, batchPages, globalLookup) {
  const jsonText = extractJsonString(rawText);
  if (!jsonText) {
    throw new Error("模型返回中未找到JSON对象");
  }

  const parsed = JSON.parse(jsonText);
  const questionList = Array.isArray(parsed?.questions) ? parsed.questions : [];
  if (!questionList.length) {
    throw new Error("模型返回JSON缺少questions数组");
  }

  return {
    questions: questionList.map((item, index) =>
      sanitizeQuestion(item, index, batchPages, globalLookup)
    ),
    batchComment: String(parsed?.batchComment || "").trim()
  };
}

function buildMessageContent(promptText, batchPages) {
  return [
    {
      type: "text",
      text: promptText
    },
    ...batchPages.map((item) => ({
      type: "image_url",
      image_url: {
        url: item.dataUrl,
        detail: "high"
      }
    }))
  ];
}

async function requestBatch({
  client,
  config,
  subjectHint,
  filesMeta,
  batch,
  batchIndex,
  totalBatches,
  globalLookup
}) {
  const promptText = buildBatchUserPrompt({
    subjectHint,
    batchIndex,
    totalBatches,
    filesMeta,
    pageMappings: batch.map((item) => ({
      pageIndex: item.pageIndex,
      label: item.label
    }))
  });

  const messages = [
    {
      role: "system",
      content: buildSystemPrompt()
    },
    {
      role: "user",
      content: buildMessageContent(promptText, batch)
    }
  ];

  try {
    const completion = await client.chat.completions.create({
      model: config.model,
      temperature: 0,
      response_format: { type: "json_object" },
      messages,
      max_tokens: 6000
    });

    const rawText = completion?.choices?.[0]?.message?.content || "";
    return parseBatchResponse(rawText, batch, globalLookup);
  } catch (error) {
    const message = String(error?.message || "");
    if (message.toLowerCase().includes("response_format")) {
      const fallback = await client.chat.completions.create({
        model: config.model,
        temperature: 0,
        messages,
        max_tokens: 6000
      });
      const rawText = fallback?.choices?.[0]?.message?.content || "";
      return parseBatchResponse(rawText, batch, globalLookup);
    }
    throw error;
  }
}

function summarize(questions) {
  const totalQuestions = questions.length;
  const correctCount = questions.filter((item) => item.decision === "correct").length;
  const partialCount = questions.filter((item) => item.decision === "partial").length;
  const wrongCount = questions.filter((item) => item.decision === "wrong").length;
  const totalScore = Number(
    questions.reduce((sum, item) => sum + (Number(item.score) || 0), 0).toFixed(2)
  );

  let fullScore = 0;
  let fullScoreKnown = true;
  questions.forEach((item) => {
    if (item.fullScore === null || item.fullScore === undefined) {
      fullScoreKnown = false;
      return;
    }
    fullScore += item.fullScore;
  });

  return {
    totalQuestions,
    correctCount,
    partialCount,
    wrongCount,
    totalScore,
    fullScore: Number(fullScore.toFixed(2)),
    fullScoreKnown
  };
}

function buildFailedBatchFallback(error, batch, batchIndex) {
  const reason = String(error?.message || "未知错误");
  const sourcePage = batch[0] || {};

  return {
    questions: [
      {
        questionNo: `批次${batchIndex + 1}-识别失败`,
        questionSummary: `该批次含 ${batch.length} 页，暂未完成自动识别`,
        originalQuestionText: "系统未能成功提取原题",
        studentAnswerText: "系统未能成功提取作答",
        subject: "未识别",
        sourcePageIndex: sourcePage.pageIndex || null,
        sourcePageLabel: sourcePage.label || "未识别来源",
        answerRegion: null,
        decision: "partial",
        score: 0,
        fullScore: null,
        deductionReason: "批次模型调用失败，未能可靠判题",
        knowledgePoints: [],
        evidenceSnippet: "无",
        remark: `系统错误：${reason}；${PROMPT_CONSTANTS.REQUIRED_REMARK}`
      }
    ],
    batchComment: `第${batchIndex + 1}批失败：${reason}`
  };
}

async function runWithConcurrency(taskFactories, concurrency) {
  const maxWorkers = Math.max(1, concurrency);
  const results = new Array(taskFactories.length);
  let cursor = 0;

  async function worker() {
    while (cursor < taskFactories.length) {
      const current = cursor;
      cursor += 1;
      results[current] = await taskFactories[current]();
    }
  }

  const workers = Array.from(
    { length: Math.min(maxWorkers, taskFactories.length) },
    () => worker()
  );
  await Promise.all(workers);
  return results;
}

async function gradeHomework({ pages, filesMeta, subjectHint, env }) {
  const normalizedPages = normalizePages(pages);
  if (!normalizedPages.length) {
    throw new Error("未检测到可批改的图片页面");
  }

  const config = getRuntimeConfig(env);
  const globalLookup = buildPageLookup(normalizedPages);
  const client = createClient(env, config);
  const chunks = chunkArray(normalizedPages, config.maxBatchSize);

  const taskFactories = chunks.map((batch, batchIndex) => async () => {
    try {
      return await requestBatch({
        client,
        config,
        subjectHint,
        filesMeta,
        batch,
        batchIndex,
        totalBatches: chunks.length,
        globalLookup
      });
    } catch (error) {
      return buildFailedBatchFallback(error, batch, batchIndex);
    }
  });

  const batchResults = await runWithConcurrency(taskFactories, config.maxConcurrency);
  const allQuestions = batchResults.flatMap((item) => item.questions || []);
  const warnings = batchResults.map((item) => item.batchComment).filter(Boolean);

  return {
    summary: summarize(allQuestions),
    questions: allQuestions,
    warnings
  };
}

async function handleApi(request, env, url) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: JSON_HEADERS });
  }

  if (url.pathname === "/api/health" && request.method === "GET") {
    return jsonResponse({
      success: true,
      now: new Date().toISOString()
    });
  }

  if (url.pathname === "/api/grade" && request.method === "POST") {
    let body = null;
    try {
      body = await request.json();
    } catch {
      return jsonResponse(
        {
          success: false,
          error: "请求体不是合法JSON"
        },
        400
      );
    }

    const { pages, filesMeta, subjectHint } = body || {};
    if (!Array.isArray(pages) || pages.length === 0) {
      return jsonResponse(
        {
          success: false,
          error: "请至少上传一页作业内容（图片或PDF页）"
        },
        400
      );
    }

    if (pages.length > 120) {
      return jsonResponse(
        {
          success: false,
          error: "单次最多支持120页，请分批上传"
        },
        400
      );
    }

    try {
      const data = await gradeHomework({
        pages,
        filesMeta: Array.isArray(filesMeta) ? filesMeta : [],
        subjectHint: typeof subjectHint === "string" ? subjectHint.trim() : "",
        env
      });

      return jsonResponse({
        success: true,
        data
      });
    } catch (error) {
      return jsonResponse(
        {
          success: false,
          error: String(error?.message || "服务异常")
        },
        500
      );
    }
  }

  return jsonResponse(
    {
      success: false,
      error: "Not Found"
    },
    404
  );
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/")) {
      return handleApi(request, env, url);
    }

    if (env.ASSETS && typeof env.ASSETS.fetch === "function") {
      return env.ASSETS.fetch(request);
    }

    return jsonResponse(
      {
        success: false,
        error: "静态资源未绑定"
      },
      500
    );
  }
};

