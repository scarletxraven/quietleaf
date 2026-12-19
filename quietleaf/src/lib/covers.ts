import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import ePub from 'epubjs';

GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();

export async function preloadPdfWorker() {
  const response = await fetch(GlobalWorkerOptions.workerSrc);
  if (!response.ok) throw new Error(`PDF worker request failed with status ${response.status}`);
  await response.body?.cancel();
}

export type ExtractedBookInfo = {
  title?: string;
  author?: string;
  cover?: string;
};

export async function extractBookInfo(file: Blob, format: 'PDF' | 'EPUB'): Promise<ExtractedBookInfo> {
  if (format === 'PDF') return extractPdfInfo(file);
  return extractEpubInfo(file);
}

async function extractPdfInfo(file: Blob): Promise<ExtractedBookInfo> {
  let loadingTask: ReturnType<typeof getDocument> | undefined;
  try {
    loadingTask = getDocument({ data: await file.arrayBuffer() });
    const pdf = await loadingTask.promise;
    const [page, metadata] = await Promise.all([
      pdf.getPage(1),
      pdf.getMetadata().catch(() => undefined),
    ]);

    const viewport = page.getViewport({ scale: 1 });
    const scale = Math.min(360 / viewport.width, 480 / viewport.height);
    const renderedViewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(renderedViewport.width);
    canvas.height = Math.ceil(renderedViewport.height);
    const context = canvas.getContext('2d');

    if (!context) return {};
    await page.render({ canvasContext: context, viewport: renderedViewport }).promise;

    const info = metadata?.info as { Title?: unknown; Author?: unknown } | undefined;
    return {
      title: typeof info?.Title === 'string' && info.Title.trim() ? info.Title.trim() : undefined,
      author: typeof info?.Author === 'string' && info.Author.trim() ? info.Author.trim() : undefined,
      cover: canvas.toDataURL('image/jpeg', 0.82),
    };
  } catch {
    return {};
  } finally {
    if (loadingTask) await loadingTask.destroy();
  }
}

async function extractEpubInfo(file: Blob): Promise<ExtractedBookInfo> {
  try {
    const book = ePub(await file.arrayBuffer());
    await book.ready;
    const metadata = await book.loaded.metadata;
    const coverUrl = await book.coverUrl();
    let cover: string | undefined;

    if (coverUrl) {
      const response = await fetch(coverUrl);
      if (response.ok) {
        cover = await resizeCover(await response.blob());
      }
    }

    return {
      title: typeof metadata.title === 'string' && metadata.title.trim() ? metadata.title.trim() : undefined,
      author: typeof metadata.creator === 'string' && metadata.creator.trim() ? metadata.creator.trim() : undefined,
      cover,
    };
  } catch {
    return {};
  }
}

function resizeCover(blob: Blob): Promise<string | undefined> {
  return new Promise((resolve) => {
    const image = new Image();
    const url = URL.createObjectURL(blob);
    image.onload = () => {
      const scale = Math.min(360 / image.naturalWidth, 480 / image.naturalHeight);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) {
        URL.revokeObjectURL(url);
        resolve(undefined);
        return;
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', 0.82));
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(undefined);
    };
    image.src = url;
  });
}
