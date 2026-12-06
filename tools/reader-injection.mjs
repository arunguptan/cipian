const LEARNING_SYNC_MARKER = 'data-cipian-learning-sync="true"';

const LEARNING_SYNC_SCRIPT = `
<script ${LEARNING_SYNC_MARKER}>
(() => {
  const readerPrefix = "vocab-reader:";
  const translationPrefix = "vocab-reader-translations:";
  if (!Storage.prototype.__cipianLearningSyncWrapped) {
    const originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      const result = originalSetItem.call(this, key, value);
      if (
        this === localStorage
        && typeof key === "string"
        && key.startsWith(readerPrefix)
        && !key.startsWith(translationPrefix)
      ) {
        window.dispatchEvent(new Event("cipian-learning-state-changed"));
      }
      return result;
    };
    Storage.prototype.__cipianLearningSyncWrapped = true;
  }
  window.addEventListener("storage", (event) => {
    if (
      event.key
      && event.key.startsWith(readerPrefix)
      && !event.key.startsWith(translationPrefix)
    ) {
      location.reload();
    }
  });
  window.addEventListener("cipian-learning-state-applied", (event) => {
    const keys = event.detail?.changedKeys || [];
    if (
      keys.some(
        (key) =>
          key.startsWith(readerPrefix)
          && !key.startsWith(translationPrefix)
      )
    ) {
      setTimeout(() => location.reload(), 50);
    }
  });
})();
</script>
<script type="module">
import { createLearningSyncManager } from "../../learning-sync-client.js";
const manager = createLearningSyncManager({ eventTarget: window });
window.cipianLearningSync = manager;
manager.init().catch((error) => {
  console.warn("[词篇] 学习同步暂不可用", error);
});
</script>`;

export function hasLearningSyncInjection(html) {
  return String(html).includes(LEARNING_SYNC_MARKER);
}

export function injectLearningSync(html) {
  const source = String(html);
  if (hasLearningSyncInjection(source)) return source;
  const closing = source.lastIndexOf("</body>");
  if (closing < 0) {
    throw new Error("无法注入学习同步：阅读器缺少 </body>");
  }
  return `${source.slice(0, closing)}${LEARNING_SYNC_SCRIPT}\n${source.slice(closing)}`;
}
