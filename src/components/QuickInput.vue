<script setup lang="ts">
import { nextTick, ref, watch } from "vue";

const props = defineProps<{
  open: boolean;
  placeholder: string;
  prompt: string;
}>();

const emit = defineEmits<{
  submit: [value: string];
  close: [];
}>();

const value = ref("");
const inputRef = ref<HTMLInputElement | null>(null);

watch(
  () => props.open,
  async (isOpen) => {
    if (!isOpen) return;
    value.value = "";
    await nextTick();
    inputRef.value?.focus();
  }
);

function onKey(e: KeyboardEvent) {
  if (e.key === "Escape") {
    e.preventDefault();
    emit("close");
  } else if (e.key === "Enter" && value.value.trim()) {
    e.preventDefault();
    emit("submit", value.value.trim());
    emit("close");
  }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="qi-backdrop" @pointerdown.self="emit('close')">
      <div class="qi" role="dialog" :aria-label="placeholder">
        <input
          ref="inputRef"
          v-model="value"
          class="qi-input"
          :placeholder="placeholder"
          spellcheck="false"
          @keydown="onKey"
          @blur="emit('close')"
        />
        <div class="qi-msg">{{ prompt }} (Press 'Enter' to confirm or 'Escape' to cancel)</div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* VS Code quick input: top-center, flat, blue focus ring. */
.qi-backdrop {
  position: fixed;
  inset: 0;
  z-index: 210;
}

.qi {
  position: absolute;
  top: 44px;
  left: 50%;
  width: min(600px, calc(100vw - 32px));
  transform: translateX(-50%);
  padding: 6px;
  border: 1px solid #454545;
  border-radius: 6px;
  background: #1f1f1f;
  box-shadow: 0 0 8px 2px rgba(0, 0, 0, 0.6);
}

.qi-input {
  width: 100%;
  height: 26px;
  padding: 0 6px;
  border: 1px solid #0078d4;
  border-radius: 2px;
  background: #313131;
  color: #cccccc;
  font: inherit;
  font-size: 13px;
  outline: none;
}

.qi-msg {
  padding: 6px 4px 2px;
  color: #cccccc;
  font-size: 12px;
}
</style>
