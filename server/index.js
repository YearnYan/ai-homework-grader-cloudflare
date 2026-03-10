import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { gradeHomework } from "./gradingService.js";

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 3030);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webDistPath = path.resolve(__dirname, "../web/dist");

app.use(cors());
app.use(
  express.json({
    // 上传图片采用base64，需放宽 body 限制
    limit: process.env.JSON_LIMIT || "120mb"
  })
);

app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    uptime: process.uptime(),
    now: new Date().toISOString()
  });
});

app.post("/api/grade", async (req, res) => {
  try {
    const { pages, filesMeta, subjectHint } = req.body || {};
    if (!Array.isArray(pages) || !pages.length) {
      return res.status(400).json({
        success: false,
        error: "请至少上传一页作业内容（图片或PDF页）"
      });
    }

    if (pages.length > 120) {
      return res.status(400).json({
        success: false,
        error: "单次最多支持120页，请分批上传"
      });
    }

    const data = await gradeHomework({
      pages,
      filesMeta: Array.isArray(filesMeta) ? filesMeta : [],
      subjectHint: typeof subjectHint === "string" ? subjectHint.trim() : ""
    });

    return res.json({
      success: true,
      data
    });
  } catch (error) {
    const message = String(error?.message || "服务异常");
    return res.status(500).json({
      success: false,
      error: message
    });
  }
});

// 统一JSON解析错误，避免返回HTML错误页
app.use((error, req, res, next) => {
  if (error instanceof SyntaxError && "body" in error) {
    return res.status(400).json({
      success: false,
      error: "请求体不是合法JSON"
    });
  }
  return next(error);
});

// 生产环境直接托管前端产物
if (process.env.NODE_ENV === "production") {
  app.use(express.static(webDistPath));
  app.get("*", (req, res) => {
    res.sendFile(path.join(webDistPath, "index.html"));
  });
}

app.listen(PORT, () => {
  console.log(`AI批改服务已启动: http://localhost:${PORT}`);
});
