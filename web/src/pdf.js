import * as pdfjs from "pdfjs-dist";

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url
).toString();

function drawToDataUrl(source, maxSide = 1600, quality = 0.84) {
  const width = source.width;
  const height = source.height;
  const ratio = maxSide / Math.max(width, height);
  const scale = Math.min(1, ratio);
  const targetWidth = Math.max(1, Math.round(width * scale));
  const targetHeight = Math.max(1, Math.round(height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const context = canvas.getContext("2d", { alpha: false });
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, targetWidth, targetHeight);
  context.drawImage(source, 0, 0, targetWidth, targetHeight);
  const dataUrl = canvas.toDataURL("image/jpeg", quality);

  canvas.width = 0;
  canvas.height = 0;
  return dataUrl;
}

export async function imageFileToDataUrl(file) {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    const dataUrl = drawToDataUrl(bitmap, 1800, 0.88);
    if (typeof bitmap.close === "function") {
      bitmap.close();
    }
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
    image.onerror = () => reject(new Error("图片读取失败"));
    image.src = URL.createObjectURL(file);
  });
}

export async function pdfFileToDataUrls(file, onProgress) {
  const buffer = await file.arrayBuffer();
  const task = pdfjs.getDocument({
    data: buffer,
    useWorkerFetch: true
  });
  const pdfDoc = await task.promise;
  const pages = [];

  for (let i = 1; i <= pdfDoc.numPages; i += 1) {
    onProgress?.(i, pdfDoc.numPages);
    const page = await pdfDoc.getPage(i);
    const baseViewport = page.getViewport({ scale: 1 });
    const ratio = 1800 / Math.max(baseViewport.width, baseViewport.height);
    const scale = Math.min(2, Math.max(1, ratio));
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const context = canvas.getContext("2d", { alpha: false });
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: context,
      viewport
    }).promise;

    const dataUrl = canvas.toDataURL("image/jpeg", 0.86);
    pages.push(dataUrl);

    canvas.width = 0;
    canvas.height = 0;
    page.cleanup();
  }

  pdfDoc.cleanup();
  task.destroy();
  return pages;
}

