import { useMemo, useState } from 'react';
import * as pdfjs from 'pdfjs-dist';

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

const SUBJECT_OPTIONS = [
  { value: '', label: '自动识别' },
  { value: '数学', label: '数学' },
  { value: '英语', label: '英语' },
  { value: '物理', label: '物理' },
  { value: '化学', label: '化学' },
  { value: '生物', label: '生物' },
  { value: '地理', label: '地理' },
  { value: '历史', label: '历史' },
  { value: '政治', label: '政治' },
  { value: '语文', label: '语文' }
];

const ACCEPTED_MIME = new Set(['image/png', 'image/jpeg', 'application/pdf']);

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function mapDecision(decision) {
  if (decision === 'correct') return '正确';
  if (decision === 'partial') return '部分正确';
  return '错误';
}

function decisionClass(decision) {
  if (decision === 'correct') return 'decision-correct';
  if (decision === 'partial') return 'decision-partial';
  return 'decision-wrong';
}

function drawToDataUrl(source, maxSide = 1600, quality = 0.84) {
  const width = source.width;
  const height = source.height;
  const ratio = maxSide / Math.max(width, height);
  const scale = Math.min(1, ratio);
  const targetWidth = Math.max(1, Math.round(width * scale));
  const targetHeight = Math.max(1, Math.round(height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const context = canvas.getContext('2d', { alpha: false });
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, targetWidth, targetHeight);
  context.drawImage(source, 0, 0, targetWidth, targetHeight);
  const dataUrl = canvas.toDataURL('image/jpeg', quality);

  canvas.width = 0;
  canvas.height = 0;
  return dataUrl;
}

async function imageFileToDataUrl(file) {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    const dataUrl = drawToDataUrl(bitmap, 1800, 0.88);
    if (typeof bitmap.close === 'function') bitmap.close();
    return dataUrl;
  }

  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      try {
        const dataUrl = drawToDataUrl(image, 1800, 0.88);
        resolve(dataUrl);
      } catch (error) {
        reject(error);
      }
    };
    image.onerror = () => reject(new Error('图片读取失败'));
    image.src = URL.createObjectURL(file);
  });
}

async function pdfFileToDataUrls(file, onProgress) {
  const buffer = await file.arrayBuffer();
  const task = pdfjs.getDocument({ data: buffer });
  const pdfDoc = await task.promise;
  const pages = [];

  for (let i = 1; i <= pdfDoc.numPages; i += 1) {
    onProgress(i, pdfDoc.numPages);
    const page = await pdfDoc.getPage(i);
    const baseViewport = page.getViewport({ scale: 1 });
    const ratio = 1800 / Math.max(baseViewport.width, baseViewport.height);
    const scale = Math.min(2, Math.max(1, ratio));
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: context,
      viewport
    }).promise;

    const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
    pages.push(dataUrl);

    canvas.width = 0;
    canvas.height = 0;
    page.cleanup();
  }

  return pages;
}

export default function App() {
  const [subjectHint, setSubjectHint] = useState('');
  const [filesMeta, setFilesMeta] = useState([]);
  const [pages, setPages] = useState([]);
  const [statusText, setStatusText] = useState('');
  const [isParsing, setIsParsing] = useState(false);
  const [isGrading, setIsGrading] = useState(false);
  const [result, setResult] = useState(null);
  const [errorText, setErrorText] = useState('');

  const totalSize = useMemo(
    () => filesMeta.reduce((sum, item) => sum + item.size, 0),
    [filesMeta]
  );

  const questionList = result?.questions ?? [];

  const onFileChange = async (event) => {
    const selected = Array.from(event.target.files || []);
    event.target.value = '';

    if (!selected.length) return;

    const unsupported = selected.filter((file) => !ACCEPTED_MIME.has(file.type));
    if (unsupported.length) {
      setErrorText(`存在不支持的文件：${unsupported.map((f) => f.name).join('、')}`);
      return;
    }

    setErrorText('');
    setResult(null);
    setStatusText('开始解析上传文件...');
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

        if (file.type === 'application/pdf') {
          setStatusText(`正在解析 PDF：${file.name}`);
          const pdfPages = await pdfFileToDataUrls(file, (pageNo, total) => {
            setStatusText(`正在解析 PDF：${file.name}（第 ${pageNo}/${total} 页）`);
          });

          pdfPages.forEach((dataUrl, index) => {
            parsedPages.push({
              sourceName: file.name,
              pageLabel: `${file.name} - 第${index + 1}页`,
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
      }

      if (!parsedPages.length) {
        throw new Error('未能解析到可用于批改的页面');
      }

      setFilesMeta(nextMeta);
      setPages(parsedPages);
      setStatusText(`解析完成：${parsedPages.length} 页，准备批改`);
    } catch (error) {
      setErrorText(error.message || '文件解析失败');
      setPages([]);
      setFilesMeta([]);
      setStatusText('');
    } finally {
      setIsParsing(false);
    }
  };

  const onStartGrading = async () => {
    if (!pages.length) {
      setErrorText('请先上传并解析文件');
      return;
    }

    setIsGrading(true);
    setErrorText('');
    setStatusText('正在提交批改任务，请稍候...');

    try {
      const response = await fetch('/api/grade', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          pages: pages.map((item) => item.dataUrl),
          filesMeta,
          subjectHint
        })
      });

      const payload = await response.json();
      if (!response.ok || !payload.success) {
        throw new Error(payload.error || '批改失败，请稍后重试');
      }

      setResult(payload.data);
      setStatusText(`批改完成：共 ${payload.data.summary.totalQuestions} 题`);
    } catch (error) {
      setErrorText(error.message || '批改失败');
      setStatusText('');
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
                <option value={option.value} key={option.value || 'auto'}>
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
              {isGrading ? '批改中...' : '开始AI批改'}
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
                {' / '}
                {result.summary.fullScoreKnown ? result.summary.fullScore : '满分不完整'}
              </strong>
              <span>总分</span>
            </div>
          </section>
        ) : null}

        {questionList.length ? (
          <section className="panel questions-panel">
            {questionList.map((question, index) => {
              const fullScoreLabel =
                question.fullScore === null || question.fullScore === undefined
                  ? '未标注'
                  : question.fullScore;

              return (
                <article className="question-card" key={`${question.questionNo}-${index}`}>
                  <header className="question-header">
                    <div className="question-main">
                      <h3>
                        题号：{question.questionNo || `第${index + 1}题`}
                        {question.subject ? ` · ${question.subject}` : ''}
                      </h3>
                      <p>{question.questionSummary || '题干信息提取不足'}</p>
                    </div>

                    <div className="score-box">
                      <span className={`decision-tag ${decisionClass(question.decision)}`}>
                        {mapDecision(question.decision)}
                      </span>
                      <strong>
                        {question.score}
                        {' / '}
                        {fullScoreLabel}
                      </strong>
                    </div>
                  </header>

                  <div className="question-body">
                    <p>
                      <span>扣分原因：</span>
                      {question.deductionReason || '无'}
                    </p>
                    <p>
                      <span>知识点：</span>
                      {Array.isArray(question.knowledgePoints) && question.knowledgePoints.length
                        ? question.knowledgePoints.join('、')
                        : '未提取'}
                    </p>
                    <p>
                      <span>证据片段：</span>
                      {question.evidenceSnippet || '未提取'}
                    </p>
                    <p className="question-note">
                      <span>备注：</span>
                      {question.remark || '无'}
                    </p>
                  </div>
                </article>
              );
            })}
          </section>
        ) : null}
      </main>
    </div>
  );
}
