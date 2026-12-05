export type RuleConfigFieldKind =
  | 'select'
  | 'radio'
  | 'text'
  | 'number'
  | 'boolean'
  | 'readonly'

export type RuleConfigSection = 'wizard' | 'custom-settings'

export type WizardStepKey = 'rule' | 'identity' | 'mqtt' | 'udp' | 'confirm'

export type ConfigFieldValues = Record<string, unknown>

export interface RuleConfigFieldOption<T = string | number | boolean> {
  value: T
  label: string
  description?: string
  badge?: string
  disabled?: boolean
  disabledReason?: string
  meta?: Record<string, unknown>
}

export interface RuleConfigFieldDependency {
  field: string
  reason: string
  isSatisfied?: (values: ConfigFieldValues) => boolean
}

export type RuleConfigValidationResult =
  | { ok: true }
  | { ok: false; message: string }

export interface RuleConfigGroupDefinition {
  id: string
  title: string
  description?: string
  section: RuleConfigSection
  wizardStep?: WizardStepKey
}

export interface RuleConfigFieldDefinition {
  key: string
  label: string
  description?: string
  kind: RuleConfigFieldKind
  group: string
  section: RuleConfigSection
  wizardStep?: WizardStepKey
  required?: boolean
  defaultValue: unknown
  placeholder?: string
  dependsOn?: readonly RuleConfigFieldDependency[]
  options?:
    | readonly RuleConfigFieldOption[]
    | ((values: ConfigFieldValues) => readonly RuleConfigFieldOption[])
  deriveValue?: (values: ConfigFieldValues) => unknown
  validate?: (value: unknown, values: ConfigFieldValues) => RuleConfigValidationResult
}

export interface EvaluatedRuleConfigField {
  definition: RuleConfigFieldDefinition
  value: unknown
  options: readonly RuleConfigFieldOption[]
  unmetDependencies: readonly RuleConfigFieldDependency[]
  disabled: boolean
  error: string | null
  valid: boolean
}

export interface EvaluatedRuleConfigSchema {
  values: ConfigFieldValues
  derived: ConfigFieldValues
  fields: Record<string, EvaluatedRuleConfigField>
  errors: Record<string, string>
  valid: boolean
}

export interface RuleConfigSchema {
  ruleId: string
  ruleLabel: string
  version: number
  groups: readonly RuleConfigGroupDefinition[]
  fields: readonly RuleConfigFieldDefinition[]
  getDefaultValues: () => ConfigFieldValues
  resolveDerivedValues: (values: ConfigFieldValues) => ConfigFieldValues
  evaluate: (values: ConfigFieldValues) => EvaluatedRuleConfigSchema
}

function isNonEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (typeof value === 'string') return value.trim().length > 0
  if (typeof value === 'number') return Number.isFinite(value)
  return true
}

export function evaluateRuleConfigSchema(
  schema: Pick<RuleConfigSchema, 'fields'>,
  rawValues: ConfigFieldValues
): EvaluatedRuleConfigSchema {
  const workingValues: ConfigFieldValues = {}

  for (const field of schema.fields) {
    if (field.kind === 'readonly' && field.deriveValue) {
      continue
    }
    workingValues[field.key] =
      rawValues[field.key] !== undefined ? rawValues[field.key] : field.defaultValue
  }

  const derived: ConfigFieldValues = {}
  for (const field of schema.fields) {
    if (field.deriveValue) {
      const derivedVal = field.deriveValue(workingValues)
      workingValues[field.key] = derivedVal
      derived[field.key] = derivedVal
    }
  }

  const evaluatedFields: Record<string, EvaluatedRuleConfigField> = {}
  const errors: Record<string, string> = {}

  for (const field of schema.fields) {
    const value = workingValues[field.key]
    const options =
      typeof field.options === 'function'
        ? field.options(workingValues)
        : (field.options ?? [])

    const unmetDependencies = (field.dependsOn ?? []).filter(dep =>
      dep.isSatisfied
        ? !dep.isSatisfied(workingValues)
        : !isNonEmptyValue(workingValues[dep.field])
    )

    let error: string | null = null

    if (unmetDependencies.length > 0) {
      if (field.required) {
        error = unmetDependencies[0].reason
      }
    } else if (field.required && !isNonEmptyValue(value)) {
      error = `请填写或选择「${field.label}」`
    } else if (
      (field.kind === 'radio' || field.kind === 'select') &&
      isNonEmptyValue(value) &&
      options.length > 0
    ) {
      const matched = options.find(opt => opt.value === value)
      if (!matched) {
        error = `「${field.label}」当前值在规则中不受支持`
      } else if (matched.disabled) {
        error = matched.disabledReason ?? `「${matched.label}」暂不可用`
      }
    }

    if (!error && unmetDependencies.length === 0 && field.validate) {
      const result = field.validate(value, workingValues)
      if (!result.ok) {
        error = result.message
      }
    }

    if (error) {
      errors[field.key] = error
    }

    evaluatedFields[field.key] = {
      definition: field,
      value,
      options,
      unmetDependencies,
      disabled: field.kind === 'readonly' || unmetDependencies.length > 0,
      error,
      valid: error === null
    }
  }

  return {
    values: workingValues,
    derived,
    fields: evaluatedFields,
    errors,
    valid: Object.keys(errors).length === 0
  }
}

export function createRuleConfigSchema(definition: {
  ruleId: string
  ruleLabel: string
  version?: number
  groups: readonly RuleConfigGroupDefinition[]
  fields: readonly RuleConfigFieldDefinition[]
}): RuleConfigSchema {
  const version = definition.version ?? 1

  const getDefaultValues = (): ConfigFieldValues => {
    const base: ConfigFieldValues = {}
    for (const field of definition.fields) {
      if (!field.deriveValue) {
        base[field.key] = field.defaultValue
      }
    }
    for (const field of definition.fields) {
      if (field.deriveValue) {
        base[field.key] = field.deriveValue(base)
      }
    }
    return base
  }

  const resolveDerivedValues = (values: ConfigFieldValues): ConfigFieldValues => {
    return evaluateRuleConfigSchema(definition, values).derived
  }

  const evaluate = (values: ConfigFieldValues): EvaluatedRuleConfigSchema => {
    return evaluateRuleConfigSchema(definition, values)
  }

  return {
    ruleId: definition.ruleId,
    ruleLabel: definition.ruleLabel,
    version,
    groups: definition.groups,
    fields: definition.fields,
    getDefaultValues,
    resolveDerivedValues,
    evaluate
  }
}
