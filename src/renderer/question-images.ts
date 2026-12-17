import type { StudyQuestion } from '../shared/contracts';
import { arr, esc, obj } from './ui.js';

export function questionImages(question: Record<string, unknown>): string {
  const images = arr(question.images).map(obj).filter(image => typeof image.file === 'string' && typeof image.alt === 'string');
  if (!images.length) return '';
  return `<div class="question-images">${images.map(({ file, alt }) => `<figure class="question-image-attachment">
    <img data-question-image="${esc(file)}" alt="${esc(alt)}" draggable="false" hidden>
    <figcaption class="muted" hidden>그림을 표시할 수 없어요. ${esc(alt)}</figcaption>
  </figure>`).join('')}</div>`;
}

export async function populateQuestionImages(root: ParentNode, question: StudyQuestion): Promise<void> {
  await Promise.all(Array.from(root.querySelectorAll<HTMLImageElement>('img[data-question-image]'), async image => {
    let url: string | undefined;
    try {
      const { bytes, mime } = await window.brainBlast.subjects.image(question.datasetId,image.dataset.questionImage!);
      if (!image.isConnected) return;
      url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: mime }));
      image.src = url;
      await image.decode();
      if (image.isConnected) image.hidden = false;
    } catch {
      const caption = image.parentElement?.querySelector('figcaption');
      if (image.isConnected && caption) caption.hidden = false;
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }));
}
