<script setup>
defineProps({ fields: Object, values: Object, readonly: Boolean })
defineEmits(['change'])
</script>
<template>
  <template v-for="(field,key) in fields" :key="key">
    <label v-if="field.enum || ['integer','number','string','boolean'].includes(field.type)">
      {{ field.title || key }}
      <select v-if="field.enum" :disabled="readonly" :value="values[key]" @change="$emit('change', key, field.enum[$event.target.selectedIndex])">
        <option v-for="value in field.enum" :key="value" :value="value">{{ value }}</option>
      </select>
      <input v-else-if="field.type === 'boolean'" type="checkbox" :disabled="readonly" :checked="values[key]" @change="$emit('change',key,$event.target.checked)" />
      <input v-else-if="field.type === 'string'" :disabled="readonly" :value="values[key]" :maxlength="field.maxLength" @input="$emit('change',key,$event.target.value)" />
      <input v-else type="number" :disabled="readonly" :value="values[key]" :min="field.minimum" :max="field.maximum" :step="field.type === 'integer' ? 1 : 'any'"
        @input="$emit('change',key,$event.target.value === '' ? '' : $event.target.valueAsNumber)" />
    </label>
  </template>
</template>
