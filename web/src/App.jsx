import { useEffect, useMemo, useState } from "react";
import { imageFileToDataUrl, pdfFileToDataUrls } from "./pdf";

const SUBJECT_OPTIONS = [
  { value: "", label: "自动识别" },
  { value: "数学", label: "数学" },
  { value: "英语", label: "英语" },
  { value: "物理", label: "物理" },
  { value: "化学", label: "化学" },
  { value: "生物", label: "生物" },
  { value: "地理", label: "地理" },
  { value: "历史", label: "历史" },
  { value: "政治", label: "政治" },
  { value: "语文", label: "语文" }
];

const FILTER_OPTIONS = [
  { value: "all", label: "全部题目" },
  { value: "wrong", label: "仅错误" },
  { value: "partial", label: "仅部分正确" },
  { value: "correct", label: "仅正确" }
];

const ACCEPTED_MIME = new Set(["image/png", "image/jpeg", "application/pdf"]);
const ACCEPTED_EXT = [".png", ".jpg", ".jpeg", ".pdf"];
const MAX_TOTAL_SIZE = 80 * 1024 * 1024;
const MAX_TOTAL_PAGES = 120;
const RESULT_CHUNK_SIZE = 40;
const REQUIRED_REMARK = "原题未见分数规则";

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function mapDecision(decision) {
  if (decision === "correct") return "正确";
  if (decision === "partial") return "部分正确";
  return "错误";
}

function decisionClass(decision) {
  if (decision === "correct") return "decision-correct";
  if (decision === "partial") return "decision-partial";
  return "decision-wrong";
}

function isSupportedFile(file) {
  if (ACCEPTED_MIME.has(file.type)) return true;
  const lowerName = String(file.name || "").toLowerCase();
  return ACCEPTED_EXT.some((ext) => lowerName.endsWith(ext));
}

function isPdfFile(file) {
  return file.type === "application/pdf" || String(file.name || "").toLowerCase().endsWith(".pdf");
}

function filterQuestion(list, filterValue) {
  if (filterValue === "all") return list;
  return list.filter((item) => item.decision === filterValue);
}

function clamp01(value, fallback = 0.5) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  if (num < 0) return 0;
  if (num > 1) return 1;
  return num;
}

function getFallbackPoint(index, total) {
  const safeTotal = Math.max(1, total);
  const cols = safeTotal <= 3 ? safeTotal : 4;
  const rows = Math.ceil(safeTotal / cols);
  const col = index % cols;
  const row = Math.floor(index / cols);
  const x = (col + 0.5) / cols;
  const y = (row + 0.5) / rows;
  return {
    x: clamp01(x, 0.5),
    y: clamp01(y, 0.5)
  };
}

function getMarkerPoint(question, index, total) {
  const region = question?.answerRegion;
  if (region && typeof region === "object") {
    return {
      x: clamp01(Number(region.x) + Number(region.width || 0) / 2, 0.5),
      y: clamp01(Number(region.y) + Number(region.height || 0) / 2, 0.5)
    };
  }
  return getFallbackPoint(index, total);
}

export default function App() {
  const [subjectHint, setSubjectHint] = useState("");
  const [filesMeta, setFilesMeta] = useState([]);
  const [pages, setPages] = useState([]);
  const [statusText, setStatusText] = useState("");
  const [isParsing, setIsParsing] = useState(false);
  const [isGrading, setIsGrading] = useState(false);
  const [result, setResult] = useState(null);
  const [errorText, setErrorText] = useState("");
  const [visibleCount, setVisibleCount] = useState(RESULT_CHUNK_SIZE);
  const [decisionFilter, setDecisionFilter] = useState("all");

  const totalSize = useMemo(() => filesMeta.reduce((sum, item) => sum + item.size, 0), [filesMeta]);
  const questionList = result?.questions ?? [];

  const filterCountMap = useMemo(
    () => ({
      all: questionList.length,
      wrong: questionList.filter((item) => item.decision === "wrong").length,
      partial: questionList.filter((item) => item.decision === "partial").length,
      correct: questionList.filter((item) => item.decision === "correct").length
    }),
    [questionList]
  );

  const filteredQuestions = useMemo(
    () => filterQuestion(questionList, decisionFilter),
    [questionList, decisionFilter]
  );

  const visibleQuestions = useMemo(
    () => filteredQuestions.slice(0, visibleCount),
    [filteredQuestions, visibleCount]
  );

  const pageLabelByIndex = useMemo(() => {
    const map = new Map();
    pages.forEach((item) => {
      map.set(item.pageIndex, item.pageLabel);
    });
    return map;
  }, [pages]);

  const pagePreviewByLabel = useMemo(() => {
    const map = new Map();
    pages.forEach((item) => {
      if (!map.has(item.pageLabel)) {
        map.set(item.pageLabel, item.dataUrl);
      }
    });
    return map;
  }, [pages]);

  const groupedQuestions = useMemo(() => {
    const groups = [];
    const groupMap = new Map();

    visibleQuestions.forEach((question, index) => {
      const sourceIndex = Number.isFinite(Number(question.sourcePageIndex))
        ? Number(question.sourcePageIndex)
        : null;
      const sourceLabel =
        String(question.sourcePageLabel || "").trim() ||
        (sourceIndex ? pageLabelByIndex.get(sourceIndex) : "") ||
        "未识别来源";
      const groupKey = sourceIndex ? `idx-${sourceIndex}` : `label-${sourceLabel}`;

      if (!groupMap.has(groupKey)) {
        const thumbnail =
          pagePreviewByLabel.get(sourceLabel) ||
          (sourceIndex ? pagePreviewByLabel.get(pageLabelByIndex.get(sourceIndex)) : null) ||
          null;

        const group = {
          key: groupKey,
          sourceLabel,
          sourceIndex,
          thumbnail,
          items: []
        };
        groupMap.set(groupKey, group);
        groups.push(group);
      }

      groupMap.get(groupKey).items.push({
        ...question,
        __displayIndex: index + 1
      });
    });

    return groups;
  }, [visibleQuestions, pageLabelByIndex, pagePreviewByLabel]);

  const visualReportData = useMemo(() => {
    const pageByIndex = new Map();
    const pageByLabel = new Map();
    pages.forEach((item) => {
      pageByIndex.set(item.pageIndex, item);
      pageByLabel.set(item.pageLabel, item);
    });

    const groups = new Map();
    questionList.forEach((question, index) => {
      const sourceIndex = Number.isFinite(Number(question.sourcePageIndex))
        ? Number(question.sourcePageIndex)
        : null;
      const sourceLabel =
        String(question.sourcePageLabel || "").trim() ||
        (sourceIndex ? pageLabelByIndex.get(sourceIndex) : "") ||
        "未识别来源";
      const key = sourceIndex ? `idx-${sourceIndex}` : `label-${sourceLabel}`;

      if (!groups.has(key)) {
        const pageRef = (sourceIndex && pageByIndex.get(sourceIndex)) || pageByLabel.get(sourceLabel);
        groups.set(key, {
          key,
          sourceIndex,
          sourceLabel,
          image: pageRef?.dataUrl || null,
          totalScore: 0,
          totalFullScore: 0,
          hasUnknownFullScore: false,
          correctCount: 0,
          partialCount: 0,
          wrongCount: 0,
          questions: []
        });
      }

      const group = groups.get(key);
      group.totalScore += Number(question.score) || 0;
      if (question.fullScore === null || question.fullScore === undefined) {
        group.hasUnknownFullScore = true;
      } else {
        group.totalFullScore += Number(question.fullScore) || 0;
      }
      if (question.decision === "correct") group.correctCount += 1;
      if (question.decision === "partial") group.partialCount += 1;
      if (question.decision === "wrong") group.wrongCount += 1;
      group.questions.push({
        ...question,
        marker: getMarkerPoint(question, group.questions.length, Math.max(1, 12)),
        orderInPage: group.questions.length + 1,
        globalOrder: index + 1
      });
    });

    const pagesSummary = Array.from(groups.values())
      .map((item) => ({
        ...item,
        totalScore: Number(item.totalScore.toFixed(2)),
        totalFullScore: Number(item.totalFullScore.toFixed(2)),
        questionCount: item.questions.length
      }))
      .sort((a, b) => {
        if (a.sourceIndex && b.sourceIndex) return a.sourceIndex - b.sourceIndex;
        if (a.sourceIndex) return -1;
        if (b.sourceIndex) return 1;
        return a.sourceLabel.localeCompare(b.sourceLabel);
      });

    const total = Math.max(1, questionList.length);
    const correctRate = Number(((filterCountMap.correct / total) * 100).toFixed(1));
    const partialRate = Number(((filterCountMap.partial / total) * 100).toFixed(1));
    const wrongRate = Number((100 - correctRate - partialRate).toFixed(1));

    return {
      pagesSummary,
      rate: {
        correctRate,
        partialRate,
        wrongRate
      }
    };
  }, [pages, questionList, pageLabelByIndex, filterCountMap]);

  useEffect(() => {
    setVisibleCount(RESULT_CHUNK_SIZE);
  }, [filteredQuestions.length]);

  const onFileChange = async (event) => {
    const selected = Array.from(event.target.files || []);
    event.target.value = "";

    if (!selected.length) return;
    const unsupported = selected.filter((file) => !isSupportedFile(file));
    if (unsupported.length) {
      setErrorText(`存在不支持的文件：${unsupported.map((f) => f.name).join("、")}`);
      return;
    }

    const selectedTotalSize = selected.reduce((sum, item) => sum + item.size, 0);
    if (selectedTotalSize > MAX_TOTAL_SIZE) {
      setErrorText(`文件总大小超过限制（${formatBytes(MAX_TOTAL_SIZE)}）`);
      return;
    }

    setErrorText("");
    setResult(null);
    setDecisionFilter("all");
    setStatusText("开始解析上传文件...");
    setIsParsing(true);

    try {
      const parsedPages = [];
      const nextMeta = [];

      for (const file of selected) {
        nextMeta.push({
          name: file.name,
          size: file.size,
          type: file.type
        });

        if (isPdfFile(file)) {
          setStatusText(`正在解析 PDF：${file.name}`);
          const pdfPages = await pdfFileToDataUrls(file, (pageNo, total) => {
            setStatusText(`正在解析 PDF：${file.name}（第 ${pageNo}/${total} 页）`);
          });

          pdfPages.forEach((dataUrl, index) => {
            parsedPages.push({
              sourceName: file.name,
              pageLabel: `${file.name}-第${index + 1}页`,
              dataUrl
            });
          });
        } else {
          setStatusText(`正在处理图片：${file.name}`);
          const dataUrl = await imageFileToDataUrl(file);
          parsedPages.push({
            sourceName: file.name,
            pageLabel: file.name,
            dataUrl
          });
        }

        if (parsedPages.length > MAX_TOTAL_PAGES) {
          throw new Error(`页面数量超过限制（最多 ${MAX_TOTAL_PAGES} 页）`);
        }
      }

      if (!parsedPages.length) {
        throw new Error("未能解析到可用于批改的页面");
      }

      const indexedPages = parsedPages.map((item, index) => ({
        ...item,
        pageIndex: index + 1
      }));

      setFilesMeta(nextMeta);
      setPages(indexedPages);
      setStatusText(`解析完成：${indexedPages.length} 页，准备批改`);
    } catch (error) {
      setErrorText(error.message || "文件解析失败");
      setPages([]);
      setFilesMeta([]);
      setStatusText("");
    } finally {
      setIsParsing(false);
    }
  };

  const onStartGrading = async () => {
    if (!pages.length) {
      setErrorText("请先上传并解析文件");
      return;
    }

    setIsGrading(true);
    setErrorText("");
    setDecisionFilter("all");
    setStatusText("正在提交批改任务，系统将分批处理题目...");

    try {
      const response = await fetch("/api/grade", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          pages,
          filesMeta,
          subjectHint
        })
      });

      const payload = await response.json();
      if (!response.ok || !payload.success) {
        throw new Error(payload.error || "批改失败，请稍后重试");
      }

      setResult(payload.data);
      setStatusText(`批改完成：共 ${payload.data.summary.totalQuestions} 题`);
    } catch (error) {
      setErrorText(error.message || "批改失败");
      setStatusText("");
    } finally {
      setIsGrading(false);
    }
  };

  return (
    <div className="page">
      <main className="container">
        <section className="panel controls-panel">
          <div className="controls-top-row">
            <label className="file-button">
              <input
                type="file"
                multiple
                accept="image/png,image/jpeg,application/pdf"
                onChange={onFileChange}
                disabled={isParsing || isGrading}
              />
              选择作业文件
            </label>

            <select
              className="subject-select"
              value={subjectHint}
              onChange={(event) => setSubjectHint(event.target.value)}
              disabled={isParsing || isGrading}
            >
              {SUBJECT_OPTIONS.map((option) => (
                <option value={option.value} key={option.value || "auto"}>
                  {option.label}
                </option>
              ))}
            </select>

            <button
              className="grade-button"
              type="button"
              onClick={onStartGrading}
              disabled={isParsing || isGrading || !pages.length}
            >
              {isGrading ? "批改中..." : "开始AI批改"}
            </button>
          </div>

          <div className="meta-row">
            <span>文件数：{filesMeta.length}</span>
            <span>页面数：{pages.length}</span>
            <span>总大小：{formatBytes(totalSize)}</span>
          </div>

          {statusText ? <p className="status-text">{statusText}</p> : null}
          {errorText ? <p className="error-text">{errorText}</p> : null}

          {!!filesMeta.length && (
            <ul className="file-list">
              {filesMeta.map((file) => (
                <li key={`${file.name}-${file.size}`}>
                  <span>{file.name}</span>
                  <span>{formatBytes(file.size)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {result ? (
          <>
            <section className="panel summary-panel">
              <div className="summary-item">
                <strong>{result.summary.totalQuestions}</strong>
                <span>总题数</span>
              </div>
              <div className="summary-item">
                <strong>{result.summary.correctCount}</strong>
                <span>正确</span>
              </div>
              <div className="summary-item">
                <strong>{result.summary.partialCount}</strong>
                <span>部分正确</span>
              </div>
              <div className="summary-item">
                <strong>{result.summary.wrongCount}</strong>
                <span>错误</span>
              </div>
              <div className="summary-item score-summary">
                <strong>
                  {result.summary.totalScore}
                  {" / "}
                  {result.summary.fullScoreKnown ? result.summary.fullScore : "满分不完整"}
                </strong>
                <span>总分</span>
              </div>
            </section>

            <section className="panel visual-report-panel">
              <div className="visual-report-head">
                <h3>可视化批改总览</h3>
                <p>
                  绿色=正确，橙色=部分正确，红色=错误。每个标记对应一道题的得分与位置。
                </p>
              </div>

              <div className="decision-rate-bar">
                <div
                  className="decision-segment segment-correct"
                  style={{ width: `${visualReportData.rate.correctRate}%` }}
                  title={`正确 ${visualReportData.rate.correctRate}%`}
                />
                <div
                  className="decision-segment segment-partial"
                  style={{ width: `${visualReportData.rate.partialRate}%` }}
                  title={`部分正确 ${visualReportData.rate.partialRate}%`}
                />
                <div
                  className="decision-segment segment-wrong"
                  style={{ width: `${visualReportData.rate.wrongRate}%` }}
                  title={`错误 ${visualReportData.rate.wrongRate}%`}
                />
              </div>

              <div className="decision-rate-labels">
                <span>正确 {visualReportData.rate.correctRate}%</span>
                <span>部分正确 {visualReportData.rate.partialRate}%</span>
                <span>错误 {visualReportData.rate.wrongRate}%</span>
              </div>

              <div className="visual-pages-grid">
                {visualReportData.pagesSummary.map((pageItem) => (
                  <article className="visual-page-card" key={`visual-${pageItem.key}`}>
                    <header className="visual-page-head">
                      <div>
                        <h4>{pageItem.sourceLabel}</h4>
                        <p>
                          页码：{pageItem.sourceIndex || "未识别"} · 题目：{pageItem.questionCount} · 得分：
                          {pageItem.totalScore}
                          {" / "}
                          {pageItem.hasUnknownFullScore ? "满分不完整" : pageItem.totalFullScore}
                        </p>
                      </div>
                      <div className="visual-page-mini">
                        <span className="mini-correct">{pageItem.correctCount}</span>
                        <span className="mini-partial">{pageItem.partialCount}</span>
                        <span className="mini-wrong">{pageItem.wrongCount}</span>
                      </div>
                    </header>

                    <div className="visual-canvas">
                      {pageItem.image ? (
                        <img src={pageItem.image} alt={pageItem.sourceLabel} className="visual-image" />
                      ) : (
                        <div className="visual-noimage">无来源图像</div>
                      )}

                      {pageItem.questions.map((question, qIndex) => {
                        const region = question.answerRegion;
                        const marker = getMarkerPoint(question, qIndex, pageItem.questions.length);
                        const left = `${marker.x * 100}%`;
                        const top = `${marker.y * 100}%`;
                        return (
                          <div key={`${pageItem.key}-${question.questionNo}-${qIndex}`}>
                            {region ? (
                              <div
                                className={`answer-region region-${question.decision}`}
                                style={{
                                  left: `${region.x * 100}%`,
                                  top: `${region.y * 100}%`,
                                  width: `${region.width * 100}%`,
                                  height: `${region.height * 100}%`
                                }}
                                title={`${question.questionNo} 区域`}
                              />
                            ) : null}

                            <div
                              className={`score-marker marker-${question.decision}`}
                              style={{ left, top }}
                              title={`${question.questionNo}：${question.score}/${question.fullScore ?? "未标注"}`}
                            >
                              <em>{question.questionNo || question.orderInPage}</em>
                              <strong>{question.score}</strong>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </article>
                ))}
              </div>
            </section>

            <section className="panel filter-panel">
              {FILTER_OPTIONS.map((item) => {
                const isActive = decisionFilter === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    className={`filter-button ${isActive ? "filter-button-active" : ""}`}
                    onClick={() => setDecisionFilter(item.value)}
                  >
                    {item.label}（{filterCountMap[item.value]}）
                  </button>
                );
              })}
            </section>

            {Array.isArray(result.warnings) && result.warnings.length > 0 ? (
              <section className="panel warning-panel">
                {result.warnings.map((warning, index) => (
                  <p key={`${warning}-${index}`}>{warning}</p>
                ))}
              </section>
            ) : null}
          </>
        ) : null}

        {filteredQuestions.length ? (
          <section className="panel questions-panel">
            {groupedQuestions.map((group) => (
              <section className="source-group" key={group.key}>
                <header className="source-header">
                  <div className="source-header-text">
                    <h3>{group.sourceLabel}</h3>
                    <p>
                      来源页码：{group.sourceIndex || "未识别"} · 本组题目：{group.items.length}
                    </p>
                  </div>
                  {group.thumbnail ? (
                    <img className="source-thumb" src={group.thumbnail} alt={group.sourceLabel} />
                  ) : (
                    <div className="source-thumb-empty">无页图</div>
                  )}
                </header>

                <div className="source-questions">
                  {group.items.map((question, index) => {
                    const fullScoreLabel =
                      question.fullScore === null || question.fullScore === undefined
                        ? "未标注"
                        : question.fullScore;
                    const hasMissingRule = String(question.remark || "").includes(REQUIRED_REMARK);

                    return (
                      <article
                        className="question-card"
                        key={`${group.key}-${question.questionNo}-${question.__displayIndex}-${index}`}
                      >
                        <div className="question-layout">
                          <section className="origin-panel">
                            <div className="origin-meta">
                              <span className="meta-chip">
                                题号：{question.questionNo || `第${question.__displayIndex}题`}
                              </span>
                              <span className="meta-chip">学科：{question.subject || "未识别"}</span>
                              <span className="meta-chip">来源：{question.sourcePageLabel}</span>
                            </div>

                            <div className="origin-block">
                              <h4>原题</h4>
                              <p>{question.originalQuestionText || question.questionSummary || "未提取"}</p>
                            </div>

                            <div className="origin-block answer-block">
                              <h4>学生作答</h4>
                              <p>{question.studentAnswerText || "未提取"}</p>
                            </div>
                          </section>

                          <section className="grading-panel">
                            <div className="grading-top">
                              <span className={`decision-tag ${decisionClass(question.decision)}`}>
                                {mapDecision(question.decision)}
                              </span>
                              <div className="score-box">
                                <strong>{question.score}</strong>
                                <small>/ {fullScoreLabel}</small>
                              </div>
                            </div>

                            <div className="grading-list">
                              <p>
                                <span>扣分原因：</span>
                                {question.deductionReason || "无"}
                              </p>
                              <p>
                                <span>知识点：</span>
                                {Array.isArray(question.knowledgePoints) && question.knowledgePoints.length
                                  ? question.knowledgePoints.join("、")
                                  : "未提取"}
                              </p>
                              <p>
                                <span>判分证据：</span>
                                {question.evidenceSnippet || "未提取"}
                              </p>
                              <p className={`question-note ${hasMissingRule ? "note-warning" : ""}`}>
                                <span>备注：</span>
                                {question.remark || "无"}
                              </p>
                            </div>
                          </section>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            ))}

            {visibleCount < filteredQuestions.length ? (
              <div className="more-wrapper">
                <button
                  type="button"
                  className="more-button"
                  onClick={() =>
                    setVisibleCount((current) =>
                      Math.min(current + RESULT_CHUNK_SIZE, filteredQuestions.length)
                    )
                  }
                >
                  加载更多（已显示 {visibleCount}/{filteredQuestions.length}）
                </button>
              </div>
            ) : null}
          </section>
        ) : result ? (
          <section className="panel empty-panel">当前筛选条件下暂无题目。</section>
        ) : null}
      </main>
    </div>
  );
}
