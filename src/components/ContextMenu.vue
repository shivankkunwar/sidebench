<script setup lang="ts">
import { nextTick, onUnmounted, ref, watch } from "vue";

export interface MenuItem {
  id: string;
  label: string;
  disabled?: boolean;
}
/** `"-"` draws a separator. */
export type MenuEntry = MenuItem | "-";

const props = defineProps<{
  open: boolean;
  x: number;
  y: number;
  items: MenuEntry[];
}>();

const emit = defineEmits<{
  select: [id: string];
  close: [];
}>();

const menuRef = ref<HTMLElement | null>(null);
const pos = ref({ left: 0, top: 0 });
const activeIdx = ref(-1);

const actionable = () =>
  props.items
    .map((it, i) => ({ it, i }))
    .filter((e): e is { it: MenuItem; i: number } => e.it !== "-" && !e.it.disabled);

function onDocPointer(e: PointerEvent) {
  if (menuRef.value && !menuRef.value.contains(e.target as Node)) emit("close");
}

function onKey(e: KeyboardEvent) {
  const list = actionable();
  if (e.key === "Escape") {
    e.preventDefault();
    emit("close");
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const cur = list.findIndex((x) => x.i === activeIdx.value);
    const next = e.key === "ArrowDown" ? (cur + 1) % list.length : (cur - 1 + list.length) % list.length;
    activeIdx.value = list[next]?.i ?? -1;
  } else if (e.key === "Enter" && activeIdx.value >= 0) {
    e.preventDefault();
    const it = props.items[activeIdx.value];
    if (it !== "-") choose(it);
  }
}

function choose(it: MenuItem) {
  if (it.disabled) return;
  emit("select", it.id);
  emit("close");
}

watch(
  () => props.open,
  async (isOpen) => {
    window.removeEventListener("pointerdown", onDocPointer, true);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", close);
    if (!isOpen) return;
    activeIdx.value = -1;
    pos.value = { left: props.x, top: props.y };
    await nextTick();
    // Keep the whole menu on screen, flipping like VS Code near edges.
    const el = menuRef.value;
    if (el) {
      const r = el.getBoundingClientRect();
      pos.value = {
        left: props.x + r.width > window.innerWidth - 4 ? Math.max(4, props.x - r.width) : props.x,
        top: props.y + r.height > window.innerHeight - 4 ? Math.max(4, props.y - r.height) : props.y,
      };
      el.focus();
    }
    window.addEventListener("pointerdown", onDocPointer, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", close);
  }
);

function close() {
  emit("close");
}

onUnmounted(() => {
  window.removeEventListener("pointerdown", onDocPointer, true);
  window.removeEventListener("keydown", onKey, true);
  window.removeEventListener("blur", close);
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      ref="menuRef"
      class="ctx-menu"
      role="menu"
      tabindex="-1"
      :style="{ left: `${pos.left}px`, top: `${pos.top}px` }"
      @contextmenu.prevent
    >
      <template v-for="(it, idx) in items" :key="idx">
        <div v-if="it === '-'" class="ctx-sep" role="separator" />
        <button
          v-else
          class="ctx-item"
          role="menuitem"
          :disabled="it.disabled"
          :data-active="idx === activeIdx"
          @pointerenter="activeIdx = idx"
          @click="choose(it)"
        >
          {{ it.label }}
        </button>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
/* VS Code Dark Modern menu. */
.ctx-menu {
  position: fixed;
  z-index: 200;
  min-width: 220px;
  padding: 4px;
  border: 1px solid #454545;
  border-radius: 6px;
  background: #1f1f1f;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.6);
  outline: none;
  font-size: 13px;
  animation: ctx-in 90ms ease-out;
  transform-origin: top left;
}

@keyframes ctx-in {
  from {
    opacity: 0;
    transform: scale(0.98);
  }
}

@media (prefers-reduced-motion: reduce) {
  .ctx-menu {
    animation: none;
  }
}

.ctx-item {
  display: block;
  width: 100%;
  height: 24px;
  padding: 0 26px 0 24px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: #cccccc;
  font: inherit;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}

.ctx-item[data-active="true"]:not(:disabled) {
  background: #0078d4;
  color: #ffffff;
}

.ctx-item:disabled {
  opacity: 0.45;
  cursor: default;
}

.ctx-sep {
  height: 1px;
  margin: 4px 0;
  background: #454545;
}
</style>
