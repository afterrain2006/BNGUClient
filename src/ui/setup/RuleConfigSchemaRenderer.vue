<script setup lang="ts">
import { computed } from 'vue'
import type {
  ConfigFieldValues,
  RuleConfigFieldDefinition,
  RuleConfigSchema,
  RuleConfigSection,
  WizardStepKey
} from '@core/rules/configSchema'

const props = defineProps<{
  schema: RuleConfigSchema
  modelValue: ConfigFieldValues
  section: RuleConfigSection
  wizardStep?: WizardStepKey
}>()

const emit = defineEmits<{
  (e: 'update:field', payload: { key: string; value: unknown }): void
}>()

const evaluated = computed(() => props.schema.evaluate(props.modelValue))

const visibleGroups = computed(() =>
  props.schema.groups.filter(
    group =>
      group.section === props.section &&
      (!props.wizardStep || group.wizardStep === props.wizardStep)
  )
)

function fieldsForGroup(groupId: string): RuleConfigFieldDefinition[] {
  return props.schema.fields.filter(
    field =>
      field.group === groupId &&
      field.section === props.section &&
      (!props.wizardStep || field.wizardStep === props.wizardStep)
  )
}

function emitFieldChange(key: string, value: unknown): void {
  emit('update:field', { key, value })
}

function handleTextInput(key: string, event: Event): void {
  emitFieldChange(key, (event.target as HTMLInputElement).value)
}

function handleNumberInput(key: string, event: Event): void {
  const raw = (event.target as HTMLInputElement).value
  emitFieldChange(key, raw === '' ? '' : Number(raw))
}

function handleSelectChange(key: string, event: Event): void {
  emitFieldChange(key, (event.target as HTMLSelectElement).value)
}

function handleCheckboxChange(key: string, event: Event): void {
  emitFieldChange(key, (event.target as HTMLInputElement).checked)
}
</script>

<template>
  <div class="schema-renderer" :data-rule-id="schema.ruleId" :data-section="section">
    <section
      v-for="group in visibleGroups"
      :key="group.id"
      class="schema-group"
      :data-group-id="group.id"
    >
      <header class="schema-group-header">
        <h4>{{ group.title }}</h4>
        <p v-if="group.description">{{ group.description }}</p>
      </header>

      <div class="schema-fields">
        <div
          v-for="field in fieldsForGroup(group.id)"
          :key="field.key"
          class="schema-field"
          :class="{
            'has-error': Boolean(evaluated.fields[field.key]?.error),
            'is-disabled': evaluated.fields[field.key]?.disabled
          }"
          :data-field-key="field.key"
        >
          <div class="field-label-row">
            <label :for="`schema-field-${schema.ruleId}-${field.key}`">
              {{ field.label }}
              <span v-if="field.required" class="required-mark">*</span>
            </label>
            <span v-if="field.kind === 'readonly'" class="derived-pill">自动派生 · 只读</span>
          </div>

          <p v-if="field.description" class="field-desc">{{ field.description }}</p>

          <!-- Dependency blocked notice -->
          <div
            v-if="evaluated.fields[field.key]?.unmetDependencies.length"
            class="field-dependency-notice"
          >
            {{ evaluated.fields[field.key].unmetDependencies[0].reason }}
          </div>

          <!-- Radio option cards -->
          <div
            v-if="field.kind === 'radio'"
            class="radio-grid"
            role="radiogroup"
            :aria-label="field.label"
          >
            <button
              v-for="opt in evaluated.fields[field.key]?.options ?? []"
              :key="String(opt.value)"
              type="button"
              class="radio-card"
              :class="{
                active: evaluated.fields[field.key]?.value === opt.value,
                disabled: Boolean(opt.disabled || evaluated.fields[field.key]?.disabled)
              }"
              :disabled="Boolean(opt.disabled || evaluated.fields[field.key]?.disabled)"
              :title="opt.disabled ? opt.disabledReason || opt.label : opt.label"
              :data-option-value="String(opt.value)"
              @click="emitFieldChange(field.key, opt.value)"
            >
              <div class="radio-card-top">
                <span class="radio-label">{{ opt.label }}</span>
                <span
                  v-if="opt.badge"
                  class="radio-badge"
                  :class="{ pending: Boolean(opt.disabled) }"
                >
                  {{ opt.badge }}
                </span>
              </div>
              <small v-if="opt.description" class="radio-desc">{{ opt.description }}</small>
            </button>
          </div>

          <!-- Select dropdown -->
          <select
            v-else-if="field.kind === 'select'"
            :id="`schema-field-${schema.ruleId}-${field.key}`"
            class="schema-select"
            :value="String(evaluated.fields[field.key]?.value ?? '')"
            :disabled="evaluated.fields[field.key]?.disabled"
            @change="handleSelectChange(field.key, $event)"
          >
            <option
              v-for="opt in evaluated.fields[field.key]?.options ?? []"
              :key="String(opt.value)"
              :value="String(opt.value)"
              :disabled="Boolean(opt.disabled)"
            >
              {{ opt.label }}
            </option>
          </select>

          <!-- Boolean toggle -->
          <label
            v-else-if="field.kind === 'boolean'"
            class="schema-toggle-row"
            :for="`schema-field-${schema.ruleId}-${field.key}`"
          >
            <input
              :id="`schema-field-${schema.ruleId}-${field.key}`"
              type="checkbox"
              :checked="Boolean(evaluated.fields[field.key]?.value)"
              :disabled="evaluated.fields[field.key]?.disabled"
              @change="handleCheckboxChange(field.key, $event)"
            />
            <span>{{ Boolean(evaluated.fields[field.key]?.value) ? '已开启' : '已关闭' }}</span>
          </label>

          <!-- Readonly derived value -->
          <div
            v-else-if="field.kind === 'readonly'"
            :id="`schema-field-${schema.ruleId}-${field.key}`"
            class="readonly-box"
            :class="{ empty: !evaluated.fields[field.key]?.value }"
          >
            <code>{{ evaluated.fields[field.key]?.value || '尚未派生（请先选择有效阵营与岗位）' }}</code>
          </div>

          <!-- Number input -->
          <input
            v-else-if="field.kind === 'number'"
            :id="`schema-field-${schema.ruleId}-${field.key}`"
            type="number"
            class="schema-input"
            :value="evaluated.fields[field.key]?.value ?? ''"
            :placeholder="field.placeholder"
            :disabled="evaluated.fields[field.key]?.disabled"
            @input="handleNumberInput(field.key, $event)"
          />

          <!-- Text input -->
          <input
            v-else
            :id="`schema-field-${schema.ruleId}-${field.key}`"
            type="text"
            class="schema-input"
            :value="String(evaluated.fields[field.key]?.value ?? '')"
            :placeholder="field.placeholder"
            :disabled="evaluated.fields[field.key]?.disabled"
            @input="handleTextInput(field.key, $event)"
          />

          <p v-if="evaluated.fields[field.key]?.error" class="field-error">
            {{ evaluated.fields[field.key]?.error }}
          </p>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.schema-renderer {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.schema-group {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px;
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.24);
  border: 1px solid rgba(255, 255, 255, 0.08);
}

.schema-group-header h4 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: #e2e8f0;
}

.schema-group-header p {
  margin: 4px 0 0;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.55);
  line-height: 1.5;
}

.schema-fields {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.schema-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.field-label-row label {
  font-size: 13px;
  font-weight: 500;
  color: rgba(255, 255, 255, 0.85);
}

.required-mark {
  color: #f87171;
  margin-left: 2px;
}

.derived-pill {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(16, 185, 129, 0.18);
  color: #6ee7b7;
}

.field-desc {
  margin: 0;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.5);
  line-height: 1.4;
}

.field-dependency-notice {
  padding: 8px 12px;
  border-radius: 6px;
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.35);
  color: #fde68a;
  font-size: 12px;
}

.radio-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px;
}

.radio-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(0, 0, 0, 0.32);
  color: #e2e8f0;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.2s, background 0.2s;
}

.radio-card:hover:not(:disabled) {
  border-color: rgba(96, 165, 250, 0.55);
  background: rgba(59, 130, 246, 0.1);
}

.radio-card.active {
  border-color: #60a5fa;
  background: rgba(59, 130, 246, 0.22);
  box-shadow: 0 0 0 1px rgba(96, 165, 250, 0.3);
}

.radio-card.disabled,
.radio-card:disabled {
  opacity: 0.55;
  cursor: not-allowed;
  border-style: dashed;
}

.radio-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 8px;
}

.radio-label {
  font-size: 13px;
  font-weight: 600;
}

.radio-badge {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.08);
  color: #cbd5e1;
}

.radio-badge.pending {
  background: rgba(245, 158, 11, 0.2);
  color: #fcd34d;
}

.radio-desc {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.52);
  line-height: 1.35;
}

.schema-select,
.schema-input {
  width: 100%;
  padding: 9px 12px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(0, 0, 0, 0.32);
  color: #f8fafc;
  font-size: 13px;
  box-sizing: border-box;
}

.schema-select option {
  background: #1e293b;
  color: #f8fafc;
}

.schema-toggle-row {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: #e2e8f0;
  cursor: pointer;
}

.readonly-box {
  padding: 9px 12px;
  border-radius: 8px;
  border: 1px solid rgba(16, 185, 129, 0.35);
  background: rgba(16, 185, 129, 0.1);
}

.readonly-box.empty {
  border-color: rgba(245, 158, 11, 0.35);
  background: rgba(245, 158, 11, 0.08);
}

.readonly-box code {
  font-family: var(--font-tech-mono, monospace);
  font-size: 13px;
  color: #a7f3d0;
}

.readonly-box.empty code {
  color: #fde68a;
}

.field-error {
  margin: 0;
  font-size: 12px;
  color: #f87171;
}
</style>
